# Building vetro-physprobe.elf

`ptr=32-bit ARM, freestanding, static, no libc`: the TV runs it from /dev/shm and
it must not need a dynamic loader (on the X22UD the dynamic .NET host is refused
while this static one still executes).

The build needs an ARM cross compiler; nothing on a stock macOS install provides
one. A container is enough:

```sh
# once
mkdir -p /tmp/vetro-cc-test && cd /tmp/vetro-cc-test
printf 'FROM debian:bookworm\nRUN apt-get update -qq && apt-get install -y -qq gcc-arm-linux-gnueabihf file\n' > Dockerfile
docker build -t vetro-armcc .

# every build
docker run --rm -v "/tmp/vetro-cc-test:/w" -v "<this dir>:/src:ro" vetro-armcc \
  arm-linux-gnueabihf-gcc -nostdlib -static -O2 -ffreestanding -fno-builtin \
  -fno-stack-protector -o /w/vetro-physprobe.elf /src/physprobe.c
```

Then copy the result over `src/vetro-physprobe.elf` and run `python3 package.py`,
which embeds it in both TPKs; `verify.py` checks that the markers are in the
packed copy.

`-fno-builtin` is not optional: without it gcc turns the hand-written `slen`
loop into a call to `strlen`, which does not exist in a `-nostdlib` link and the
build fails at `undefined reference to 'strlen'`.

Smoke test without a TV, using qemu-user (a container with `qemu-user-static`):

```sh
docker run --rm -v "/tmp/vetro-cc-test:/w" -w /w debian:bookworm bash -c \
  'cp vetro-physprobe.elf /tmp/p && chmod 755 /tmp/p && qemu-arm-static /tmp/p; cat /tmp/vetro-physprobe.txt'
```

With no `/dev/sdp_mem` it prints `sm_open=e2` and still reaches `PHYSPROBE_DONE`.
To exercise the child-fault path, `touch /dev/sdp_mem` first: the plain and fixed
probes then map and die on the read, each as `<label>_sig=7`, and the run still
completes — which is the property the fixed-map probes rely on.
