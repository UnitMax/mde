#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_ENGINE
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_GENERATION
#define MINIAUDIO_IMPLEMENTATION
#include "miniaudio.h"
#include <transcribe.h>
#include <algorithm>
#include <iostream>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

// stdout is reserved for the parent. Capture runs in its own short-lived
// process so the microphone can close independently of model loading.
static void capture(ma_device*, void*, const void* input, ma_uint32 frames) {
  if (fwrite(input, sizeof(float), frames, stdout) != frames || fflush(stdout)) std::exit(1);
}

static int microphone(bool list) {
  ma_context context;
  if (ma_context_init(nullptr, 0, nullptr, &context) != MA_SUCCESS) return 1;
  if (context.backend == ma_backend_null) return 1;
  ma_device_info* devices;
  ma_uint32 count;
  if (ma_context_get_devices(&context, nullptr, nullptr, &devices, &count) != MA_SUCCESS) return 1;
  if (list) {
    for (ma_uint32 i = 0; i < count; ++i) std::cout << devices[i].name << '\n';
    return 0;
  }
  std::string name;
  if (!std::getline(std::cin, name)) return 1;
  auto config = ma_device_config_init(ma_device_type_capture);
  if (!name.empty()) {
    for (ma_uint32 i = 0; i < count; ++i) {
      if (name == devices[i].name) config.capture.pDeviceID = &devices[i].id;
    }
    if (!config.capture.pDeviceID) return 1;
  }
  config.capture.format = ma_format_f32;
  config.capture.channels = 1;
  config.sampleRate = 16000;
  config.dataCallback = capture;
  ma_device device;
  if (ma_device_init(&context, &config, &device) != MA_SUCCESS) return 1;
  if (ma_device_start(&device) != MA_SUCCESS) return 1;
  std::cin.get();
  ma_device_uninit(&device);
  ma_context_uninit(&context);
  return 0;
}

int main(int argc, char** argv) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  if (argc != 2) return 1;
  const std::string mode(argv[1]);
  if (mode == "devices" || mode == "capture") return microphone(mode == "devices");

  constexpr auto gpu =
#ifdef __APPLE__
    TRANSCRIBE_BACKEND_METAL;
#else
    TRANSCRIBE_BACKEND_VULKAN;
#endif
  if (mode == "probe") {
    std::cout << (transcribe_backend_available(gpu) ? "available" : "unavailable") << std::endl;
    return 0;
  }

  std::string path, language;
  if (!std::getline(std::cin, path) || !std::getline(std::cin, language)) return 1;
  transcribe_model_load_params load;
  transcribe_model_load_params_init(&load);
  load.backend = mode == "cpu" ? TRANSCRIBE_BACKEND_CPU : gpu;
  transcribe_session* session = nullptr;
  if (transcribe_open(path.c_str(), &load, nullptr, &session) != TRANSCRIBE_OK) return 2;
  std::cout << transcribe_model_backend(transcribe_get_model(session)) << std::endl;
  transcribe_run_params run;
  transcribe_run_params_init(&run);
  if (!language.empty()) run.language = language.c_str();
  uint32_t samples;
  while (std::cin.read(reinterpret_cast<char*>(&samples), sizeof(samples))) {
    if (!samples || samples > 16000 * 120) return 3;
    std::vector<float> pcm(samples);
    if (!std::cin.read(reinterpret_cast<char*>(pcm.data()), samples * sizeof(float))) return 3;
    if (transcribe_run(session, pcm.data(), samples, &run) != TRANSCRIBE_OK) return 4;
    const char* result = transcribe_full_text(session);
    std::string text(result ? result : "");
    std::replace(text.begin(), text.end(), '\n', ' ');
    std::cout << text << std::endl;
  }
  transcribe_close(session);
}
