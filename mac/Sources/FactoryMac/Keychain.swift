import Foundation
import Security

/// Session tokens only. Passwords are never stored.
enum Keychain {
  private static func query(_ id: UUID) -> [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword, kSecAttrService: "ai.zelto.factory.mac.session",
      kSecAttrAccount: id.uuidString,
    ]
  }
  static func token(_ id: UUID) -> String? {
    var query = query(id)
    query[kSecReturnData] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
    return String(decoding: data, as: UTF8.self)
  }
  static func set(_ token: String?, for id: UUID) {
    SecItemDelete(query(id) as CFDictionary)
    guard let token else { return }
    var query = query(id)
    query[kSecValueData] = Data(token.utf8)
    query[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(query as CFDictionary, nil)
  }
}
