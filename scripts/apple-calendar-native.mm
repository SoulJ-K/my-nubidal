#import <Foundation/Foundation.h>
#import <EventKit/EventKit.h>
#include <node_api.h>
#include <memory>
#include <string>

namespace {
EKAuthorizationStatus Permission() {
  return [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
}

// CalDAV describes the calendar type. The user confirms its iCloud account in the picker.
bool CanWrite(EKCalendar *calendar) {
  return calendar != nil && calendar.source != nil && calendar.source.sourceType == EKSourceTypeCalDAV &&
    calendar.type == EKCalendarTypeCalDAV && calendar.allowsContentModifications && !calendar.isSubscribed;
}

id ListCalendars() {
  if (@available(macOS 14.0, *)) {
    if (Permission() != EKAuthorizationStatusFullAccess) return @"permission";
    EKEventStore *store = [EKEventStore new];
    NSMutableArray *calendars = [NSMutableArray array];
    for (EKCalendar *calendar in [store calendarsForEntityType:EKEntityTypeEvent]) {
      if (CanWrite(calendar) && calendar.calendarIdentifier.length && calendar.source.sourceIdentifier.length &&
          calendar.title.length && calendar.source.title.length) {
        [calendars addObject:@{@"id": calendar.calendarIdentifier, @"sourceId": calendar.source.sourceIdentifier,
          @"name": calendar.title, @"source": calendar.source.title}];
      }
    }
    return calendars;
  }
  return @"unavailable";
}

id SaveEvent(NSDictionary *request) {
  NSDictionary *target = request[@"target"];
  if (![target isKindOfClass:NSDictionary.class] || ![target[@"provider"] isEqual:@"icloud"] || target[@"confirmedByUser"] != (__bridge id)kCFBooleanTrue)
    return @"unconfirmed";
  NSString *calendarId = target[@"id"], *sourceId = target[@"sourceId"];
  if (![calendarId isKindOfClass:NSString.class] || !calendarId.length ||
      ![sourceId isKindOfClass:NSString.class] || !sourceId.length) return @"unconfirmed";
  if (@available(macOS 14.0, *)) {
    if (Permission() != EKAuthorizationStatusFullAccess) return @"permission";
  } else return @"permission";

  EKEventStore *store = [EKEventStore new];
  NSDictionary *item = request[@"event"];
  EKCalendar *calendar = [store calendarWithIdentifier:calendarId];
  if (!CanWrite(calendar) || ![calendar.source.sourceIdentifier isEqualToString:sourceId]) return @"missing";

  BOOL allDay = [item[@"kind"] isEqual:@"all-day"];
  NSTimeZone *zone = allDay ? [NSTimeZone defaultTimeZone] : [NSTimeZone timeZoneWithName:item[@"timeZone"]];
  if (!zone) return @"retry";
  NSCalendar *civil = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  civil.timeZone = zone;
  NSDate *start, *end;
  if (allDay) {
    NSArray<NSString *> *digits = [item[@"date"] componentsSeparatedByString:@"-"];
    if (digits.count != 3) return @"retry";
    NSDateComponents *parts = [NSDateComponents new];
    parts.year = digits[0].integerValue;
    parts.month = digits[1].integerValue;
    parts.day = digits[2].integerValue;
    NSDate *date = [civil dateFromComponents:parts];
    if (!date) return @"retry";
    NSDateComponents *actual = [civil components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay fromDate:date];
    if (actual.year != parts.year || actual.month != parts.month || actual.day != parts.day) return @"retry";
    start = [civil startOfDayForDate:date];
    end = [civil startOfDayForDate:[civil dateByAddingUnit:NSCalendarUnitDay value:1 toDate:start options:0]];
  } else {
    start = [NSDate dateWithTimeIntervalSince1970:[item[@"at"] doubleValue] / 1000];
    end = [start dateByAddingTimeInterval:60];
  }

  NSString *marker = [@"Jarvis Pet: " stringByAppendingString:request[@"key"]];
  if ([request[@"checkOnly"] boolValue]) {
    // Read only to settle an uncertain write, and only within the original calendar and date range.
    NSPredicate *query = [store predicateForEventsWithStartDate:[start dateByAddingTimeInterval:-172800]
      endDate:[end dateByAddingTimeInterval:172800] calendars:@[calendar]];
    __block BOOL found = NO;
    [store enumerateEventsMatchingPredicate:query usingBlock:^(EKEvent *event, BOOL *stop) {
      if ([[event.notes componentsSeparatedByCharactersInSet:[NSCharacterSet newlineCharacterSet]] containsObject:marker]) {
        found = YES;
        *stop = YES;
      }
    }];
    return found ? @"saved" : @"uncertain";
  }

  if (@available(macOS 14.0, *)) {
    if (Permission() != EKAuthorizationStatusFullAccess) return @"permission";
  }
  EKEvent *event = [EKEvent eventWithEventStore:store];
  event.calendar = calendar;
  event.title = item[@"title"];
  event.allDay = allDay;
  event.timeZone = allDay ? nil : zone;
  event.startDate = start;
  event.endDate = end;
  event.notes = marker;
  return [store saveEvent:event span:EKSpanThisEvent commit:YES error:nullptr] ? @"saved" : @"uncertain";
}

void Receive(napi_env env, napi_value callback, void *, void *data) {
  std::unique_ptr<std::string> json(static_cast<std::string *>(data));
  if (!env || !callback) return;
  napi_value value, receiver;
  if (napi_create_string_utf8(env, json->data(), json->size(), &value) == napi_ok &&
      napi_get_undefined(env, &receiver) == napi_ok) napi_call_function(env, receiver, callback, 1, &value, nullptr);
}

void Send(napi_threadsafe_function channel, id result) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingFragmentsAllowed error:nullptr];
  auto json = data ? new std::string(static_cast<const char *>(data.bytes), data.length) : new std::string("\"unavailable\"");
  if (napi_call_threadsafe_function(channel, json, napi_tsfn_nonblocking) != napi_ok) delete json;
  napi_release_threadsafe_function(channel, napi_tsfn_release);
}

napi_value CalendarCommand(napi_env env, napi_callback_info info) {
  size_t count = 3, length;
  napi_value args[3], resource, value;
  napi_valuetype callback;
  if (!NSThread.isMainThread || napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
      napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok || length > 16384 ||
      napi_typeof(env, args[1], &callback) != napi_ok || callback != napi_function) {
    napi_throw_error(env, nullptr, "INVALID_CALENDAR_COMMAND");
    return nullptr;
  }
  std::string requestJSON(length + 1, '\0');
  napi_get_value_string_utf8(env, args[0], requestJSON.data(), requestJSON.size(), &length);
  NSData *data = [NSData dataWithBytes:requestJSON.data() length:length];
  NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nullptr];
  if (![request isKindOfClass:NSDictionary.class] ||
      ![@[@"list", @"save"] containsObject:request[@"operation"] ?: NSNull.null]) {
    napi_throw_error(env, nullptr, "INVALID_CALENDAR_COMMAND");
    return nullptr;
  }
  napi_threadsafe_function channel;
  if (napi_create_string_utf8(env, "apple-calendar", NAPI_AUTO_LENGTH, &resource) != napi_ok ||
      napi_create_threadsafe_function(env, args[1], nullptr, resource, 1, 1, nullptr, nullptr,
        nullptr, Receive, &channel) != napi_ok) {
    napi_throw_error(env, nullptr, "CALENDAR_COMMAND_FAILED");
    return nullptr;
  }
  napi_unref_threadsafe_function(env, channel);
  static dispatch_queue_t queue = dispatch_queue_create("jarvis.apple-calendar", DISPATCH_QUEUE_SERIAL);
  dispatch_block_t work = ^{
    @autoreleasepool {
      @try {
        Send(channel, [request[@"operation"] isEqual:@"list"] ? ListCalendars() : SaveEvent(request));
      } @catch (NSException *) {
        Send(channel, [request[@"operation"] isEqual:@"list"] ? @"unavailable" : @"uncertain");
      }
    }
  };
  if (@available(macOS 14.0, *)) {
    if ([request[@"operation"] isEqual:@"list"] && [request[@"ask"] boolValue] &&
        (Permission() == EKAuthorizationStatusNotDetermined || Permission() == EKAuthorizationStatusWriteOnly)) {
      EKEventStore *store = [EKEventStore new];
      [store requestFullAccessToEventsWithCompletion:^(BOOL, NSError *) {
        // Keep the requesting store alive through the callback; permission was requested on the main thread.
        (void)store;
        dispatch_async(queue, work);
      }];
      napi_get_undefined(env, &value);
      return value;
    }
  }
  dispatch_async(queue, work);
  napi_get_undefined(env, &value);
  return value;
}
}

napi_status ExportAppleCalendar(napi_env env, napi_value exports) {
  const napi_property_descriptor method = {"appleCalendar", nullptr, CalendarCommand, nullptr, nullptr, nullptr, napi_default, nullptr};
  return napi_define_properties(env, exports, 1, &method);
}
