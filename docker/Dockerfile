FROM debian:bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential libncurses-dev zlib1g-dev gawk git gettext libssl-dev \
      xsltproc rsync wget ca-certificates unzip zstd file python3 python3-setuptools \
      squashfs-tools binwalk u-boot-tools bzip2 xz-utils \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m builder && mkdir -p /work /out && chown builder /work /out
USER builder
WORKDIR /work
