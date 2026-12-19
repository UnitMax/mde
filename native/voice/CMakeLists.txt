cmake_minimum_required(VERSION 3.22)
project(mde_voice LANGUAGES C CXX)
include(FetchContent)
if(MSVC)
  # ggml assertions embed __FILE__. Strip the checkout prefix from both
  # project sources and dependencies built under node_modules/.cache.
  get_filename_component(repo_root "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
  file(TO_NATIVE_PATH "${repo_root}" native_root)
  add_compile_options("/d1trimfile:${native_root}" /MP6)
else()
  add_compile_options("-ffile-prefix-map=${CMAKE_BINARY_DIR}=." "-ffile-prefix-map=${CMAKE_SOURCE_DIR}=.")
endif()
FetchContent_Declare(transcribe
  GIT_REPOSITORY https://github.com/handy-computer/transcribe.cpp.git
  GIT_TAG fcdf11ce393741db1bf7a84c9d3b6d74c6684866)
set(TRANSCRIBE_BUILD_TESTS OFF CACHE BOOL "")
set(TRANSCRIBE_BUILD_EXAMPLES OFF CACHE BOOL "")
set(TRANSCRIBE_X86_CONSERVATIVE ON CACHE BOOL "")
FetchContent_MakeAvailable(transcribe)
target_include_directories(transcribe PUBLIC "${transcribe_SOURCE_DIR}/include")
file(DOWNLOAD https://raw.githubusercontent.com/mackron/miniaudio/0.11.23/miniaudio.h
  "${CMAKE_BINARY_DIR}/miniaudio.h" TLS_VERIFY ON
  EXPECTED_HASH SHA256=7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6)
add_executable(voice main.cpp)
target_compile_features(voice PRIVATE cxx_std_17)
target_include_directories(voice PRIVATE "${CMAKE_BINARY_DIR}")
target_link_libraries(voice PRIVATE transcribe ${CMAKE_DL_LIBS})
install(TARGETS voice RUNTIME DESTINATION . COMPONENT Voice)
if(MSVC)
  target_compile_options(voice PRIVATE /utf-8)
endif()
