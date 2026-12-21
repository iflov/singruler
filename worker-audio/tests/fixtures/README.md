# Synthetic audio fixtures

Generated with Homebrew FFmpeg 9.1. All audio is a two-second 440 Hz sine generated locally. The video-only input is a one-second black frame. Commands run in this directory.

```sh
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=44100:duration=2' -ac 2 -c:a aac -b:a 96k tone-stereo-44100.m4a
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=2' -ac 1 -c:a aac -b:a 64k -f adts tone-mono-48000.aac
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=2' -ac 2 -c:a libopus -b:a 64k -f webm tone-stereo-48000.webm
ffmpeg -v error -f lavfi -i 'color=c=black:s=16x16:r=1:d=1' -c:v mpeg4 -an no-audio.mp4
```

The false-duration variant is generated in the test by replacing the eight-byte EBML Duration value with 1.0 (milliseconds). ADTS has no container duration field. Neither fixture includes external recordings.
