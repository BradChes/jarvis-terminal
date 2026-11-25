import XCTest

// Replaced by the tester for each ticket: one test method per acceptance criterion or edge case.
final class CriteriaTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func test_01_appLaunches() {
        let app = Jarvis.launch()
        screenshot("01-launch", of: app)
    }
}
