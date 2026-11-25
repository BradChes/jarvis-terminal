import XCTest

/// Helpers for Jarvis manual-test scripts. The app under test is set in Target.swift
/// (or overridden with TEST_RUNNER_JARVIS_TARGET_BUNDLE_ID when running xcodebuild).
enum Jarvis {
    static var bundleID: String {
        ProcessInfo.processInfo.environment["JARVIS_TARGET_BUNDLE_ID"] ?? JarvisTarget.bundleID
    }

    /// Launch (or relaunch) the app under test with optional launch arguments.
    @discardableResult
    static func launch(arguments: [String] = [], file: StaticString = #filePath, line: UInt = #line) -> XCUIApplication {
        XCTAssertNotEqual(bundleID, "REPLACE_WITH_APP_BUNDLE_ID", "Set the app under test in Target.swift", file: file, line: line)
        let app = XCUIApplication(bundleIdentifier: bundleID)
        app.launchArguments = arguments
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "The app did not reach the foreground", file: file, line: line)
        return app
    }
}

extension XCTestCase {
    /// Take a named screenshot and keep it in the result bundle (exported by Jarvis afterwards).
    func screenshot(_ name: String, of app: XCUIApplication? = nil) {
        let shot = app?.screenshot() ?? XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Wait for an element to exist, failing the test with a clear message if it doesn't.
    @discardableResult
    func waitFor(_ element: XCUIElement, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "Not found within \(Int(timeout))s: \(element)", file: file, line: line)
        return element
    }
}
