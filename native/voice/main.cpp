#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_ENGINE
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_GENERATION
#define MINIAUDIO_IMPLEMENTATION
#include "miniaudio.h"
#include <transcribe.h>
#include <transcribe/parakeet.h>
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
  transcribe_capabilities caps;
  transcribe_capabilities_init(&caps);
  const auto* model = transcribe_get_model(session);
  // Every streamed step re-encodes several seconds of context, which a CPU
  // cannot keep up with in real time, so live preview is GPU-only.
  const bool streams = mode != "cpu" && transcribe_model_get_capabilities(model, &caps) == TRANSCRIBE_OK &&
    caps.supports_streaming;
  std::cout << (streams ? "stream" : "offline") << std::endl;
  transcribe_run_params run;
  transcribe_run_params_init(&run);
  if (!language.empty()) run.language = language.c_str();
  // Buffered Parakeet models default to 2.08 s of lookahead; 1.12 s keeps
  // the preview close to speech at nearly the same accuracy.
  transcribe_parakeet_buffered_stream_ext buffered;
  transcribe_parakeet_buffered_stream_ext_init(&buffered);
  buffered.chunk_ms = buffered.right_ms = 560;
  transcribe_stream_params stream;
  transcribe_stream_params_init(&stream);
  if (transcribe_model_accepts_ext_kind(model, TRANSCRIBE_EXT_SLOT_STREAM, TRANSCRIBE_EXT_KIND_PARAKEET_BUFFERED_STREAM)) {
    stream.family = &buffered.ext;
  }
  const auto clean = [](const char* text) {
    std::string line(text ? text : "");
    for (char& c : line) if (c == '\n' || c == '\r' || c == '\t') c = ' ';
    return line;
  };
  // Requests: kind, sample count, float samples. R runs one utterance
  // offline, F feeds the stream (starting it if needed), E finishes it and
  // X abandons it. Every request but X answers with exactly one line.
  uint32_t header[2];
  std::vector<float> pcm;
  while (std::cin.read(reinterpret_cast<char*>(header), sizeof(header))) {
    const uint32_t kind = header[0], samples = header[1];
    if (samples > 16000 * 300 || ((kind == 'R' || kind == 'F') && !samples)) return 3;
    pcm.resize(samples);
    if (samples && !std::cin.read(reinterpret_cast<char*>(pcm.data()), samples * sizeof(float))) return 3;
    if (kind == 'R') {
      transcribe_stream_reset(session);
      if (transcribe_run(session, pcm.data(), samples, &run) != TRANSCRIBE_OK) return 4;
      std::cout << 'T' << clean(transcribe_full_text(session)) << std::endl;
    } else if (kind == 'F' || kind == 'E') {
      bool ok = streams;
      if (ok && transcribe_stream_get_state(session) != TRANSCRIBE_STREAM_ACTIVE) {
        ok = transcribe_stream_begin(session, &run, &stream) == TRANSCRIBE_OK;
      }
      if (ok && samples) ok = transcribe_stream_feed(session, pcm.data(), samples, nullptr) == TRANSCRIBE_OK;
      if (ok && kind == 'E') ok = transcribe_stream_finalize(session, nullptr) == TRANSCRIBE_OK;
      transcribe_stream_text text;
      transcribe_stream_text_init(&text);
      if (ok) ok = transcribe_stream_get_text(session, &text) == TRANSCRIBE_OK;
      if (!ok) {
        transcribe_stream_reset(session);
        std::cout << '!' << std::endl;
      } else if (kind == 'E') {
        std::cout << 'T' << clean(text.full_text) << std::endl;
        transcribe_stream_reset(session);
      } else {
        std::cout << 'P' << clean(text.committed_text) << '\t' << clean(text.tentative_text) << std::endl;
      }
    } else if (kind == 'X') {
      transcribe_stream_reset(session);
    } else {
      return 3;
    }
  }
  transcribe_close(session);
}
