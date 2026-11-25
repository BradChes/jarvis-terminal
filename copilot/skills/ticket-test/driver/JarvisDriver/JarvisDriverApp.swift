import SwiftUI

// Placeholder host app. UI test bundles need a host target; the tests drive the app under test by bundle ID instead.
@main
struct JarvisDriverApp: App {
    var body: some Scene {
        WindowGroup { Text("Jarvis test driver") }
    }
}
