#!/usr/bin/env bash
# Builds ffmpeg + ffprobe for the Mac app from source, LGPL only (no --enable-gpl, no non-free parts).
# Video Mode needs: decoding (built in), VP8 + Opus for preview copies (libvpx and libopus, both BSD),
# H.264 through the Mac's own VideoToolbox encoder as a fallback, ProRes (built in).
# Usage: scripts/build-ffmpeg-mac.sh <arm64|x86_64> <output dir>   (runs on an Apple Silicon Mac; x86_64 is cross-built)
set -euo pipefail
ARCH="$1"; OUT="$(mkdir -p "$2" && cd "$2" && pwd)"
FFMPEG_V=7.1.1; VPX_V=1.15.2; OPUS_V=1.5.2; MINOS=12.0
W="$(mktemp -d)"; D="$W/deps"; mkdir -p "$D"
export CC="clang -arch $ARCH" CXX="clang++ -arch $ARCH" CFLAGS="-mmacosx-version-min=$MINOS" CXXFLAGS="-mmacosx-version-min=$MINOS" LDFLAGS="-mmacosx-version-min=$MINOS"
J=$(sysctl -n hw.ncpu)
get() { curl -fsSL --retry 4 -o "$W/$2" "$1"; shasum -a 256 "$W/$2"; tar -xzf "$W/$2" -C "$W"; }

get "https://github.com/webmproject/libvpx/archive/refs/tags/v$VPX_V.tar.gz" vpx.tgz
( cd "$W/libvpx-$VPX_V"
  [ "$ARCH" = arm64 ] && T=arm64-darwin21-gcc || T=x86_64-darwin21-gcc
  ./configure --target=$T --prefix="$D" --disable-examples --disable-tools --disable-docs --disable-unit-tests --enable-pic --enable-vp8 --enable-vp9 --disable-shared --enable-static
  make -j"$J" && make install )

get "https://github.com/xiph/opus/archive/refs/tags/v$OPUS_V.tar.gz" opus.tgz
( cd "$W/opus-$OPUS_V"
  cmake -S . -B b -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=$ARCH -DCMAKE_OSX_DEPLOYMENT_TARGET=$MINOS -DCMAKE_INSTALL_PREFIX="$D" -DBUILD_SHARED_LIBS=OFF -DOPUS_BUILD_PROGRAMS=OFF -DOPUS_BUILD_TESTING=OFF
  cmake --build b -j"$J" && cmake --install b )

get "https://github.com/FFmpeg/FFmpeg/archive/refs/tags/n$FFMPEG_V.tar.gz" ffmpeg.tgz
( cd "$W/FFmpeg-n$FFMPEG_V"
  X=(); [ "$ARCH" = arm64 ] || X=(--enable-cross-compile --target-os=darwin)
  PKG_CONFIG_PATH="$D/lib/pkgconfig" ./configure --prefix="$W/inst" --arch=$ARCH --cc="clang -arch $ARCH" --cxx="clang++ -arch $ARCH" ${X[@]+"${X[@]}"} \
    --extra-cflags="-mmacosx-version-min=$MINOS -I$D/include" --extra-ldflags="-mmacosx-version-min=$MINOS -L$D/lib" --pkg-config-flags=--static \
    --disable-autodetect --enable-videotoolbox --enable-audiotoolbox --enable-zlib --enable-libvpx --enable-libopus \
    --disable-doc --disable-ffplay --disable-debug --disable-network --enable-static --disable-shared
  if grep -q "^CONFIG_GPL=yes" ffbuild/config.mak; then echo "GPL parts enabled: refusing"; exit 1; fi
  make -j"$J" && make install
  cp COPYING.LGPLv2.1 "$OUT/LICENSE.txt" )
cp "$W/inst/bin/ffmpeg" "$W/inst/bin/ffprobe" "$OUT/"
chmod 755 "$OUT/ffmpeg" "$OUT/ffprobe"
otool -L "$OUT/ffmpeg" | grep -v -E "^\S|/System/Library/|/usr/lib/" && { echo "unexpected library link"; exit 1; } || true
{ echo "ffmpeg $FFMPEG_V ($ARCH), LGPL build with libvpx $VPX_V and libopus $OPUS_V (BSD)."
  echo "Source code: https://github.com/FFmpeg/FFmpeg/tree/n$FFMPEG_V  https://github.com/webmproject/libvpx  https://github.com/xiph/opus"
  echo "Built with: scripts/build-ffmpeg-mac.sh"; } > "$OUT/VERSION.txt"
rm -rf "$W"
echo "built $OUT"; ls -la "$OUT"
