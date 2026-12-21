FROM python:3.12-slim AS ffmpeg-build

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates curl nasm xz-utils \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN curl --fail --show-error --silent --location --proto '=https' \
      https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz -o ffmpeg.tar.xz \
  && echo '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433  ffmpeg.tar.xz' | sha256sum -c - \
  && tar -xJf ffmpeg.tar.xz

WORKDIR /build/ffmpeg-9.1
RUN ./configure \
      --disable-autodetect --disable-everything --disable-network \
      --disable-doc --disable-debug --disable-ffplay --disable-ffprobe \
      --disable-avdevice --disable-swscale --disable-gpl --disable-nonfree \
      --enable-protocol=fd,pipe --enable-demuxer=mov,aac,matroska \
      --enable-decoder=aac,opus --enable-parser=aac,opus \
      --enable-encoder=pcm_f32le --enable-muxer=pcm_f32le \
      --enable-filter=aresample,aformat,anull \
  && make -j4 ffmpeg \
  && strip ffmpeg

FROM python:3.12-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends libsndfile1 \
  && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --from=ffmpeg-build /build/ffmpeg-9.1/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-build /build/ffmpeg-9.1/COPYING.LGPLv2.1 /usr/local/share/doc/ffmpeg/COPYING.LGPLv2.1
COPY worker_audio/ ./worker_audio/

CMD ["python", "-m", "worker_audio"]
