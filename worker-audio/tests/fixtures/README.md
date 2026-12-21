# Synthetic audio fixtures

Generated with Homebrew FFmpeg 9.1 and Apple's `/usr/bin/afconvert`. All audio is a two-second 440 Hz sine generated locally. The video-only input is a one-second black frame. Commands run in this directory.

```sh
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=44100:duration=2' -ac 2 -c:a aac -b:a 96k tone-stereo-44100.m4a
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=2' -ac 1 -c:a aac -b:a 64k -f adts tone-mono-48000.aac
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=2' -ac 2 -c:a libopus -b:a 64k -f webm tone-stereo-48000.webm
ffmpeg -v error -f lavfi -i 'color=c=black:s=16x16:r=1:d=1' -c:v mpeg4 -an no-audio.mp4
```

Apple AAC-LC fixtures, from the same 44.1 kHz stereo PCM source:

```sh
python3 - <<'PY'
import math, struct, wave
with wave.open('/tmp/tone-apple-stereo-44100.wav', 'wb') as wav:
    wav.setnchannels(2)
    wav.setsampwidth(2)
    wav.setframerate(44100)
    wav.writeframes(b''.join(struct.pack('<hh', sample, sample)
                            for i in range(88200)
                            for sample in [int(4095 * math.sin(2 * math.pi * 440 * i / 44100))]))
PY
/usr/bin/afconvert -f adts -d aac -b 96000 /tmp/tone-apple-stereo-44100.wav tone-apple-stereo-44100.aac
/usr/bin/afconvert -f m4af -d aac -b 96000 /tmp/tone-apple-stereo-44100.wav tone-apple-stereo-44100.m4a
```

## ADTS length

ADTS has no container duration or gapless priming/padding fields. For these AAC-LC files, each raw data block contains 1024 samples. The block counts were measured independently by walking the ADTS frames: verify each sync word, advance by the 13-bit frame length `((header[3] & 3) << 11) | (header[4] << 3) | (header[5] >> 5)`, and sum `(header[6] & 3) + 1` (`number_of_raw_data_blocks_in_frame + 1`) until EOF. Both files were fully consumed. Their headers identify AAC-LC and one raw data block in every frame.

| Fixture | Sample rate | Frames / raw data blocks | Expected decoded duration |
|---|---:|---:|---:|
| `tone-mono-48000.aac` | 48000 | 95 | 97280 / 48000 = 2.026666667 s |
| `tone-apple-stereo-44100.aac` | 44100 | 89 | 91136 / 44100 = 2.066575964 s |

Tests use these measured block counts as constants, with one source-rate sample of duration tolerance for resampling. The `(2112 + 1023) / sample_rate` excess bound applies to these AAC-LC fixtures and their FFmpeg and Apple encoders.

The false-duration variant is generated in the test by replacing the eight-byte EBML Duration value with 1.0 (milliseconds). All fixtures use synthetic recordings.
