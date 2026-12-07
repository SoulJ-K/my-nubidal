import Darwin
import Foundation
import Network
import SystemConfiguration

// Report only link and route state. This process does not create a network connection.
let wifi = NWPathMonitor(requiredInterfaceType: .wifi)
let other = NWPathMonitor(prohibitedInterfaceTypes: [.wifi])

func report(_ tag: String, _ state: Bool?) {
    print(tag + (state.map { $0 ? "1" : "0" } ?? "?"))
    fflush(stdout)
}

func watch(_ monitor: NWPathMonitor, tag: String) {
    monitor.pathUpdateHandler = { path in
        switch path.status {
        case .satisfied: report(tag, true)
        case .unsatisfied: report(tag, false)
        case .requiresConnection: report(tag, nil)
        @unknown default: report(tag, nil)
        }
    }
    monitor.start(queue: .main)
}

let interfaceList = SCDynamicStoreKeyCreateNetworkInterface(nil, kSCDynamicStoreDomainState)
var wifiLinkKeys: Set<String> = []
func watchWifiLinks(_ store: SCDynamicStore) {
    let interfaces = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] ?? []
    let wifiInterfaces = interfaces.filter { interface in
        SCNetworkInterfaceGetInterfaceType(interface) as String? == (kSCNetworkInterfaceTypeIEEE80211 as String)
    }
    // BSD device labels select the local Link records. They never leave this process.
    let found = wifiInterfaces.compactMap { interface -> String? in
        guard let device = SCNetworkInterfaceGetBSDName(interface) else { return nil }
        return SCDynamicStoreKeyCreateNetworkInterfaceEntity(nil, kSCDynamicStoreDomainState,
            device, kSCEntNetLink) as String
    }
    let keys = found.count == wifiInterfaces.count ? Set(found) : []
    if wifiLinkKeys != keys { report("l", nil) }
    let subscriptions = [interfaceList as String] + Array(keys)
    wifiLinkKeys = SCDynamicStoreSetNotificationKeys(store, subscriptions as CFArray, nil) ? keys : []
}

func linkActive(_ value: Any?) -> Bool? {
    guard let link = value as? [String: Any] else { return nil }
    func checkedBoolean(_ value: Any?) -> Bool? {
        guard let value, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return nil }
        return value as? Bool
    }
    if let detaching = link[kSCPropNetLinkDetaching as String], checkedBoolean(detaching) != false { return nil }
    return checkedBoolean(link[kSCPropNetLinkActive as String])
}

func aggregateWifiLink(_ states: [Bool?]) -> Bool? {
    if states.contains(true) { return true }
    return states.isEmpty || states.contains(nil) ? nil : false
}

func reportWifiLink(_ store: SCDynamicStore) {
    guard !wifiLinkKeys.isEmpty else { report("l", nil); return }
    let values = SCDynamicStoreCopyMultiple(store, Array(wifiLinkKeys) as CFArray, nil) as? [String: Any] ?? [:]
    report("l", aggregateWifiLink(wifiLinkKeys.map { key in linkActive(values[key]) }))
}

let linkStore = SCDynamicStoreCreate(nil, "Jarvis Wi-Fi Link" as CFString, { store, changed, _ in
    let changedKeys = changed as? [String] ?? []
    if changedKeys.isEmpty {
        // An empty callback means the SystemConfiguration server restarted.
        report("l", nil)
        watchWifiLinks(store)
    } else if changedKeys.contains(interfaceList as String) {
        watchWifiLinks(store)
    }
    reportWifiLink(store)
}, nil)
if let store = linkStore {
    watchWifiLinks(store)
    if SCDynamicStoreSetDispatchQueue(store, .main) { reportWifiLink(store) }
}

watch(wifi, tag: "w")
watch(other, tag: "o")

// The parent owns the write end, so a normal exit or a crash stops the helper.
let parentPipe = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
parentPipe.setEventHandler {
    var unused: UInt8 = 0
    if read(STDIN_FILENO, &unused, 1) == 0 {
        wifi.cancel()
        other.cancel()
        if let store = linkStore { SCDynamicStoreSetDispatchQueue(store, nil) }
        exit(EXIT_SUCCESS)
    }
}
parentPipe.resume()
dispatchMain()
