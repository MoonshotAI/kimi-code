#import <AppKit/AppKit.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <cstring>
#include <unordered_map>

static NSInteger TextInputWindowLevel(__unsafe_unretained id self, SEL) {
  if (![self isKindOfClass:[NSView class]]) return NSNormalWindowLevel;
  NSWindow* window = ((NSView*)self).window;
  return window != nil ? window.level : NSNormalWindowLevel;
}

static void InstallTextInputWindowLevel(Class targetClass) {
  if (targetClass == Nil || ![targetClass isSubclassOfClass:[NSView class]] ||
      ![targetClass conformsToProtocol:@protocol(NSTextInputClient)]) {
    return;
  }
  SEL selector = @selector(windowLevel);
  if ([targetClass instancesRespondToSelector:selector]) return;
  objc_method_description method =
      protocol_getMethodDescription(@protocol(NSTextInputClient), selector, NO, YES);
  const char* types = method.types != nullptr ? method.types : "q@:";
  class_addMethod(targetClass, selector, reinterpret_cast<IMP>(TextInputWindowLevel), types);
}

static void ConfigureTextInputClients(NSView* root) {
  if (root == nil) return;
  InstallTextInputWindowLevel([root class]);
  for (NSView* subview in root.subviews) {
    ConfigureTextInputClients(subview);
  }
}

static NSWindow* WindowFromValue(napi_env env, napi_value argument) {
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, argument, &data, &length) != napi_ok ||
      length != sizeof(void*) || ![NSThread isMainThread]) {
    napi_throw_type_error(env, nullptr, "Invalid screenshot window handle");
    return nullptr;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSView* view = (__bridge NSView*)pointer;
  NSWindow* window = view.window;
  if (window == nil) {
    napi_throw_error(env, nullptr, "Screenshot window is unavailable");
    return nullptr;
  }
  return window;
}

static NSWindow* WindowFromHandle(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value argument;
  if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) != napi_ok || count != 1) {
    napi_throw_type_error(env, nullptr, "Invalid screenshot window handle");
    return nullptr;
  }
  return WindowFromValue(env, argument);
}

static napi_value ConfigureOverlay(napi_env env, napi_callback_info info) {
  NSWindow* window = WindowFromHandle(env, info);
  if (window == nil) return nullptr;
  window.animationBehavior = NSWindowAnimationBehaviorNone;
  InstallTextInputWindowLevel(NSClassFromString(@"RenderWidgetHostViewCocoa"));
  ConfigureTextInputClients(window.contentView);
  napi_value result;
  NSString* windowId = [NSString stringWithFormat:@"%ld", (long)window.windowNumber];
  napi_create_string_utf8(env, windowId.UTF8String, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value ConfigurePin(napi_env env, napi_callback_info info) {
  NSWindow* window = WindowFromHandle(env, info);
  if (window == nil) return nullptr;
  SEL selector = NSSelectorFromString(@"_setPreventsActivation:");
  if (![window respondsToSelector:selector]) {
    napi_throw_error(env, nullptr, "nonactivating-pin-unsupported");
    return nullptr;
  }
  ((void (*)(id, SEL, BOOL))objc_msgSend)(window, selector, YES);
  window.animationBehavior = NSWindowAnimationBehaviorNone;
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static char kNeverMainKey;
static std::unordered_map<Class, IMP> inheritedCanBecomeMain;

static BOOL CanBecomeMainWindow(__unsafe_unretained id self, SEL selector) {
  if (objc_getAssociatedObject(self, &kNeverMainKey) != nil) return NO;
  for (Class owner = object_getClass(self); owner != Nil; owner = class_getSuperclass(owner)) {
    auto found = inheritedCanBecomeMain.find(owner);
    if (found != inheritedCanBecomeMain.end()) {
      return reinterpret_cast<BOOL (*)(id, SEL)>(found->second)(self, selector);
    }
  }
  return YES;
}

static napi_value PreventMain(napi_env env, napi_callback_info info) {
  NSWindow* window = WindowFromHandle(env, info);
  if (window == nil) return nullptr;
  Class owner = [window class];
  SEL selector = @selector(canBecomeMainWindow);
  if (inheritedCanBecomeMain.find(owner) == inheritedCanBecomeMain.end()) {
    IMP inherited = class_getMethodImplementation(class_getSuperclass(owner), selector);
    Method method = class_getInstanceMethod(owner, selector);
    IMP replacement = reinterpret_cast<IMP>(CanBecomeMainWindow);
    if (class_addMethod(owner, selector, replacement, method_getTypeEncoding(method))) {
      inheritedCanBecomeMain[owner] = inherited;
    } else {
      inheritedCanBecomeMain[owner] = method_setImplementation(method, replacement);
    }
  }
  objc_setAssociatedObject(window, &kNeverMainKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static char kClickThroughMonitorKey;
static char kClickThroughRegionsKey;
static char kClickThroughCloseObserverKey;

static void SyncClickThrough(NSWindow* window) {
  if (window == nil) return;
  NSArray* regions = objc_getAssociatedObject(window, &kClickThroughRegionsKey);
  if (regions == nil) return;

  if (window.ignoresMouseEvents == NO && [NSEvent pressedMouseButtons] != 0) return;

  NSRect contentBounds = window.contentView.bounds;
  BOOL hit = NO;
  if (regions.count > 0 && window.isVisible) {
    NSPoint local = [window convertPointFromScreen:[NSEvent mouseLocation]];
    CGFloat topY = contentBounds.size.height - local.y;
    for (NSValue* value in regions) {
      NSRect rect = value.rectValue;
      if (local.x >= rect.origin.x && local.x <= rect.origin.x + rect.size.width &&
          topY >= rect.origin.y && topY <= rect.origin.y + rect.size.height) {
        hit = YES;
        break;
      }
    }
  }

  BOOL ignore = !hit;
  if (window.ignoresMouseEvents != ignore) window.ignoresMouseEvents = ignore;
}

static void RemoveClickThroughMonitor(NSWindow* window) {
  if (window == nil) return;
  id monitor = objc_getAssociatedObject(window, &kClickThroughMonitorKey);
  if (monitor != nil) {
    [NSEvent removeMonitor:monitor];
    objc_setAssociatedObject(window, &kClickThroughMonitorKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  id closeObserver = objc_getAssociatedObject(window, &kClickThroughCloseObserverKey);
  if (closeObserver != nil) {
    [[NSNotificationCenter defaultCenter] removeObserver:closeObserver];
    objc_setAssociatedObject(window, &kClickThroughCloseObserverKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  objc_setAssociatedObject(window, &kClickThroughRegionsKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static napi_value InstallClickThrough(napi_env env, napi_callback_info info) {
  NSWindow* window = WindowFromHandle(env, info);
  if (window == nil) return nullptr;
  RemoveClickThroughMonitor(window);
  objc_setAssociatedObject(window, &kClickThroughRegionsKey, @[], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  window.ignoresMouseEvents = YES;

  __weak NSWindow* weakWindow = window;
  NSEventMask mask = NSEventMaskMouseMoved | NSEventMaskLeftMouseDragged | NSEventMaskRightMouseDragged |
                     NSEventMaskOtherMouseDragged | NSEventMaskLeftMouseUp | NSEventMaskRightMouseUp |
                     NSEventMaskOtherMouseUp;
  id monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent*(NSEvent* event) {
    SyncClickThrough(weakWindow);
    return event;
  }];
  objc_setAssociatedObject(window, &kClickThroughMonitorKey, monitor, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

  id closeObserver = [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowWillCloseNotification
                                                                       object:window
                                                                        queue:[NSOperationQueue mainQueue]
                                                                   usingBlock:^(NSNotification* note) {
    RemoveClickThroughMonitor(weakWindow);
  }];
  objc_setAssociatedObject(window, &kClickThroughCloseObserverKey, closeObserver, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value SetClickThroughRegions(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2];
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count < 2) {
    napi_throw_type_error(env, nullptr, "Expected window handle and regions");
    return nullptr;
  }
  NSWindow* window = WindowFromValue(env, args[0]);
  if (window == nil) return nullptr;

  bool isArray = false;
  uint32_t length = 0;
  napi_is_array(env, args[1], &isArray);
  if (!isArray) {
    napi_throw_type_error(env, nullptr, "Regions must be an array");
    return nullptr;
  }
  napi_get_array_length(env, args[1], &length);

  NSMutableArray* regions = [NSMutableArray arrayWithCapacity:length];
  for (uint32_t i = 0; i < length; i++) {
    napi_value item;
    napi_value prop;
    double x = 0, y = 0, width = 0, height = 0;
    napi_get_element(env, args[1], i, &item);
    napi_get_named_property(env, item, "x", &prop);
    napi_get_value_double(env, prop, &x);
    napi_get_named_property(env, item, "y", &prop);
    napi_get_value_double(env, prop, &y);
    napi_get_named_property(env, item, "width", &prop);
    napi_get_value_double(env, prop, &width);
    napi_get_named_property(env, item, "height", &prop);
    napi_get_value_double(env, prop, &height);
    if (width > 0 && height > 0) [regions addObject:[NSValue valueWithRect:NSMakeRect(x, y, width, height)]];
  }

  objc_setAssociatedObject(window, &kClickThroughRegionsKey, regions, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  SyncClickThrough(window);

  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value RemoveClickThrough(napi_env env, napi_callback_info info) {
  RemoveClickThroughMonitor(WindowFromHandle(env, info));
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value configure;
  napi_create_function(env, "configure", NAPI_AUTO_LENGTH, ConfigureOverlay, nullptr, &configure);
  napi_set_named_property(env, exports, "configure", configure);
  napi_value configurePin;
  napi_create_function(env, "configurePin", NAPI_AUTO_LENGTH, ConfigurePin, nullptr, &configurePin);
  napi_set_named_property(env, exports, "configurePin", configurePin);
  napi_value preventMain;
  napi_create_function(env, "preventMain", NAPI_AUTO_LENGTH, PreventMain, nullptr, &preventMain);
  napi_set_named_property(env, exports, "preventMain", preventMain);
  napi_value installClickThrough;
  napi_create_function(env, "installClickThrough", NAPI_AUTO_LENGTH, InstallClickThrough, nullptr, &installClickThrough);
  napi_set_named_property(env, exports, "installClickThrough", installClickThrough);
  napi_value setClickThroughRegions;
  napi_create_function(env, "setClickThroughRegions", NAPI_AUTO_LENGTH, SetClickThroughRegions, nullptr, &setClickThroughRegions);
  napi_set_named_property(env, exports, "setClickThroughRegions", setClickThroughRegions);
  napi_value removeClickThrough;
  napi_create_function(env, "removeClickThrough", NAPI_AUTO_LENGTH, RemoveClickThrough, nullptr, &removeClickThrough);
  napi_set_named_property(env, exports, "removeClickThrough", removeClickThrough);
  return exports;
}

NAPI_MODULE(screenshot_overlay, Init)
