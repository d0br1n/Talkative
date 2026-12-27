import Foundation
public typealias OSStatus = Int32
public typealias CFTypeRef = AnyObject
public typealias CFDictionary = NSDictionary
public typealias CFString = NSString
public let kSecClass: CFString = "kSecClass", kSecClassGenericPassword: CFString = "kSecClassGenericPassword", kSecAttrService: CFString = "kSecAttrService", kSecAttrAccount: CFString = "kSecAttrAccount"
public let kSecReturnData: CFString = "kSecReturnData", kSecMatchLimit: CFString = "kSecMatchLimit", kSecMatchLimitOne: CFString = "kSecMatchLimitOne", kSecValueData: CFString = "kSecValueData"
public let kSecAttrAccessible: CFString = "kSecAttrAccessible", kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: CFString = "kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"
public let errSecSuccess: OSStatus = 0, errSecItemNotFound: OSStatus = -25300
public func SecItemCopyMatching(_ q: CFDictionary, _ r: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus { 0 }
public func SecItemUpdate(_ q: CFDictionary, _ a: CFDictionary) -> OSStatus { 0 }
public func SecItemAdd(_ q: CFDictionary, _ r: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus { 0 }
public func SecItemDelete(_ q: CFDictionary) -> OSStatus { 0 }
