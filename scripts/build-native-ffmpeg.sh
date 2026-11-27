#!/bin/sh
set -eu
work=$(pwd)
prefix=$work/lame-install
jobs=$1
export PATH_SEPARATOR=';' GREP=grep EGREP='grep -E' FGREP='grep -F' SED=sed AWK=awk LD=ld

cd lame-3.100
CC=gcc AR=ar RANLIB=ranlib sh ./configure \
  --build=x86_64-w64-mingw32 --host=x86_64-w64-mingw32 --prefix="$prefix" \
  --enable-static --disable-shared --disable-frontend --disable-decoder
make -j "$jobs"
make install

cd "$work/FFmpeg-n9.1"
sh ./configure --arch=x86_64 --target-os=mingw32 --enable-static --disable-shared \
  --disable-autodetect --disable-network --disable-doc --disable-x86asm \
  --disable-ffplay --disable-ffprobe --disable-everything --enable-decoders \
  --enable-libmp3lame --extra-cflags="-I../lame-install/include" --extra-ldflags="-L../lame-install/lib -static" \
  --enable-protocol=file,pipe --enable-demuxer=mov,mp3,wav \
  --enable-muxer=ipod,mp3,wav,null,mp4 --enable-indev=lavfi \
  --enable-filter=aresample,aformat,anull,null,scale,sine,testsrc2,format \
  --enable-encoder=aac,libmp3lame,pcm_s16le,mpeg4,wrapped_avframe
make -j "$jobs" ffmpeg.exe
strip ffmpeg.exe
