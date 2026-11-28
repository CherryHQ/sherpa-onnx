#include "onnxruntime_c_api.h"

/* DirectML does not exist on Windows 7; export the stubbed ordinal so
 * onnxruntime-node@1.25.1 loads cleanly and falls back to CPU execution. */
OrtStatus* ORT_API_CALL OrtSessionOptionsAppendExecutionProvider_DML(
    OrtSessionOptions* options,
    int device_id) {
  (void)options;
  (void)device_id;
  return OrtGetApiBase()->GetApi(1)->CreateStatus(
      ORT_NOT_IMPLEMENTED, "DirectML is not supported on Windows 7");
}
