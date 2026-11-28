#import <Foundation/Foundation.h>
#import <Network/Network.h>
#include <node_api.h>
#include <cerrno>
#include <string>

enum class LocalNetworkProbeResult {
  Granted,
  Denied,
  NotDetermined,
  Unknown,
};

struct ProbeRequest {
  napi_async_work work;
  napi_deferred deferred;
  std::string host;
  int32_t port;
  int32_t timeoutMs;
  LocalNetworkProbeResult result;
};

static void ExecuteProbe(napi_env env, void* data) {
  auto* request = static_cast<ProbeRequest*>(data);
  request->result = LocalNetworkProbeResult::Unknown;
  @autoreleasepool {
    NSString* port = [NSString stringWithFormat:@"%d", request->port];
    nw_endpoint_t endpoint = nw_endpoint_create_host(request->host.c_str(), port.UTF8String);
    if (endpoint == nil) return;
    nw_parameters_t parameters =
        nw_parameters_create_secure_udp(NW_PARAMETERS_DISABLE_PROTOCOL, NW_PARAMETERS_DEFAULT_CONFIGURATION);
    if (parameters == nil) return;
    nw_parameters_set_include_peer_to_peer(parameters, true);
    nw_connection_t connection = nw_connection_create(endpoint, parameters);
    if (connection == nil) return;

    dispatch_queue_t queue =
        dispatch_queue_create("com.kimi.code.desktop.local-network-probe", DISPATCH_QUEUE_SERIAL);
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block bool finished = false;
    auto finish = ^(LocalNetworkProbeResult result) {
      if (finished) return;
      finished = true;
      request->result = result;
      nw_connection_set_state_changed_handler(connection, nil);
      nw_connection_cancel(connection);
      dispatch_semaphore_signal(done);
    };

    nw_connection_set_queue(connection, queue);
    nw_connection_set_state_changed_handler(connection, ^(nw_connection_state_t state, nw_error_t error) {
      switch (state) {
        case nw_connection_state_ready:
          finish(LocalNetworkProbeResult::Granted);
          break;
        case nw_connection_state_waiting: {
          nw_path_t path = nw_connection_copy_current_path(connection);
          if (path != nil &&
              nw_path_get_status(path) == nw_path_status_unsatisfied &&
              nw_path_get_unsatisfied_reason(path) == nw_path_unsatisfied_reason_local_network_denied) {
            finish(LocalNetworkProbeResult::Denied);
          }
          break;
        }
        case nw_connection_state_failed:
          if (error != nil &&
              nw_error_get_error_domain(error) == nw_error_domain_posix &&
              nw_error_get_error_code(error) == EPERM) {
            finish(LocalNetworkProbeResult::Denied);
          } else {
            finish(LocalNetworkProbeResult::Unknown);
          }
          break;
        case nw_connection_state_cancelled:
          finish(LocalNetworkProbeResult::Unknown);
          break;
        default:
          break;
      }
    });
    nw_connection_start(connection);

    int64_t timeoutNs = static_cast<int64_t>(request->timeoutMs) * NSEC_PER_MSEC;
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, timeoutNs)) != 0) {
      dispatch_sync(queue, ^{
        if (finished) return;
        finished = true;
        request->result = LocalNetworkProbeResult::NotDetermined;
        nw_connection_set_state_changed_handler(connection, nil);
        nw_connection_cancel(connection);
      });
    }
  }
}

static const char* ResultString(LocalNetworkProbeResult result) {
  switch (result) {
    case LocalNetworkProbeResult::Granted:
      return "granted";
    case LocalNetworkProbeResult::Denied:
      return "denied";
    case LocalNetworkProbeResult::NotDetermined:
      return "not-determined";
    default:
      return "unknown";
  }
}

static void CompleteProbe(napi_env env, napi_status status, void* data) {
  auto* request = static_cast<ProbeRequest*>(data);
  if (status != napi_ok) {
    napi_value message;
    napi_create_string_utf8(env, "local-network-probe-cancelled", NAPI_AUTO_LENGTH, &message);
    napi_value error;
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, request->deferred, error);
  } else {
    napi_value result;
    napi_create_string_utf8(env, ResultString(request->result), NAPI_AUTO_LENGTH, &result);
    napi_resolve_deferred(env, request->deferred, result);
  }
  napi_delete_async_work(env, request->work);
  delete request;
}

static napi_value Probe(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3];
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3) {
    napi_throw_type_error(env, nullptr, "Invalid local network probe arguments");
    return nullptr;
  }
  size_t hostLength = 0;
  if (napi_get_value_string_utf8(env, args[0], nullptr, 0, &hostLength) != napi_ok ||
      hostLength == 0 || hostLength > 63) {
    napi_throw_type_error(env, nullptr, "Invalid local network probe host");
    return nullptr;
  }
  char hostBuffer[64] = {};
  size_t copied = 0;
  auto* request = new ProbeRequest{};
  if (napi_get_value_string_utf8(env, args[0], hostBuffer, sizeof(hostBuffer), &copied) != napi_ok ||
      napi_get_value_int32(env, args[1], &request->port) != napi_ok ||
      napi_get_value_int32(env, args[2], &request->timeoutMs) != napi_ok ||
      request->port < 1 || request->port > 65535 ||
      request->timeoutMs < 100 || request->timeoutMs > 10_000) {
    delete request;
    napi_throw_type_error(env, nullptr, "Invalid local network probe options");
    return nullptr;
  }
  request->host.assign(hostBuffer, copied);
  napi_value promise;
  napi_value name;
  napi_create_promise(env, &request->deferred, &promise);
  napi_create_string_utf8(env, "LocalNetworkProbe", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, nullptr, name, ExecuteProbe, CompleteProbe, request, &request->work);
  napi_queue_async_work(env, request->work);
  return promise;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value probe;
  napi_create_function(env, "probe", NAPI_AUTO_LENGTH, Probe, nullptr, &probe);
  napi_set_named_property(env, exports, "probe", probe);
  return exports;
}

NAPI_MODULE(local_network_probe, Init)
