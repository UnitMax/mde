// The system calls of gate-net.adb, one small function each. Every descriptor is non-blocking and closed on exec.
// Bytes are counted by the kernel: a function returns how many, GATE_NOTHING when there are none right now, or
// GATE_OVER when the other side is gone.
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

enum { GATE_NOTHING = -1, GATE_OVER = -2 };

static void stop(int signal) {
  (void)signal;
  _exit(0);
}

static void fail(const char *what) {
  fprintf(stderr, "gate: %s: %s\n", what, strerror(errno));
  exit(1);
}

// Prepares the process and returns the number of this run.
uint64_t gate_start(void) {
  uint64_t run;
  // The first process of a container is not ended by a signal it does not handle.
  signal(SIGTERM, stop);
  signal(SIGINT, stop);
  signal(SIGPIPE, SIG_IGN);
  if (getrandom(&run, sizeof run, 0) != sizeof run) fail("random number");
  return run;
}

// Listens on the socket file <root>/<name>/gate.sock, or ends the program.
int gate_listen(const char *root, const char *name) {
  struct sockaddr_un address = {.sun_family = AF_UNIX};
  char folder[sizeof address.sun_path];
  int size = snprintf(folder, sizeof folder, "%s/%s", root, name);
  int length = snprintf(address.sun_path, sizeof address.sun_path, "%s/%s/gate.sock", root, name);
  if (size < 0 || length < 0 || (size_t)length >= sizeof address.sun_path) {
    errno = ENAMETOOLONG;
    fail(root);
  }
  if (mkdir(folder, 0700) != 0 && errno != EEXIST) fail(folder);
  // One left by an earlier run would be refused; only this process writes in the folder.
  if (unlink(address.sun_path) != 0 && errno != ENOENT) fail(address.sun_path);
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
  if (fd < 0) fail("socket");
  if (bind(fd, (struct sockaddr *)&address, sizeof address) != 0) fail(address.sun_path);
  if (chmod(address.sun_path, 0600) != 0 || listen(fd, SOMAXCONN) != 0) fail(address.sun_path);
  return fd;
}

int gate_accept(int listener) {
  int fd = accept4(listener, NULL, NULL, SOCK_NONBLOCK | SOCK_CLOEXEC);
  return fd >= 0 ? fd : GATE_NOTHING;
}

// Starts a TCP connection to an IPv6 address, or to the IPv4 address in ::ffff:a.b.c.d. The address is 16 bytes.
int gate_connect(const uint8_t *address, uint16_t port) {
  static const uint8_t mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
  struct sockaddr_in v4 = {.sin_family = AF_INET, .sin_port = htons(port)};
  struct sockaddr_in6 v6 = {.sin6_family = AF_INET6, .sin6_port = htons(port)};
  int is_v4 = memcmp(address, mapped, sizeof mapped) == 0;
  memcpy(&v4.sin_addr, address + 12, 4);
  memcpy(&v6.sin6_addr, address, 16);

  int fd = socket(is_v4 ? AF_INET : AF_INET6, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
  if (fd < 0) return GATE_OVER;
  int on = 1, seconds = 30;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
  setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &on, sizeof on);
  setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &seconds, sizeof seconds);
  setsockopt(fd, IPPROTO_TCP, TCP_KEEPINTVL, &seconds, sizeof seconds);
  int result = is_v4 ? connect(fd, (struct sockaddr *)&v4, sizeof v4) : connect(fd, (struct sockaddr *)&v6, sizeof v6);
  if (result != 0 && errno != EINPROGRESS) {
    close(fd);
    return GATE_OVER;
  }
  return fd;
}

// Whether a started connection, which poll found to be over with starting, is there.
int gate_connected(int fd) {
  int error = 0;
  socklen_t size = sizeof error;
  return getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) == 0 && error == 0;
}

static int outcome(ssize_t count) {
  if (count > 0) return (int)count;
  if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) return GATE_NOTHING;
  return GATE_OVER;
}

int gate_receive(int fd, uint8_t *data, int size) { return outcome(recv(fd, data, (size_t)size, 0)); }

int gate_send(int fd, const uint8_t *data, int size) { return outcome(send(fd, data, (size_t)size, MSG_NOSIGNAL)); }

// With abort_it, what the kernel has not sent yet is thrown away.
void gate_close(int fd, int abort_it) {
  struct linger now = {.l_onoff = 1, .l_linger = 0};
  if (abort_it) setsockopt(fd, SOL_SOCKET, SO_LINGER, &now, sizeof now);
  close(fd);
}

// Milliseconds of a clock that never runs backwards.
int64_t gate_clock(void) {
  struct timespec now;
  if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) fail("clock");
  return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

// Waits until one of the descriptors is ready. flags has 1 for "to read" and 2 for "to write": what is wanted on the
// way in, what is ready on the way out. A connection that failed counts as ready for all that was wanted.
void gate_wait(const int *fds, int *flags, int count, int milliseconds) {
  static struct pollfd polled[1024];
  if (count > 1024) {
    errno = EINVAL;
    fail("wait");
  }
  for (int i = 0; i < count; i++) {
    polled[i].fd = fds[i];
    polled[i].events = (short)((flags[i] & 1 ? POLLIN : 0) | (flags[i] & 2 ? POLLOUT : 0));
    polled[i].revents = 0;
  }
  int ready = poll(polled, (nfds_t)count, milliseconds);
  if (ready < 0 && errno != EINTR) fail("poll");
  for (int i = 0; i < count; i++) {
    int seen = ready > 0 ? polled[i].revents : 0;
    int broken = seen & (POLLERR | POLLHUP | POLLNVAL);
    flags[i] = ((flags[i] & 1) && (broken || (seen & POLLIN)) ? 1 : 0) |
               ((flags[i] & 2) && (broken || (seen & POLLOUT)) ? 2 : 0);
  }
}
