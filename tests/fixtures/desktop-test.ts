/** The official runner opts into native app launches explicitly. */
export const desktopTest = {
  skip: process.env.JARVIS_TEST_DESKTOP === '1' ? false : '데스크톱 실행 검사 (--desktop)',
};
