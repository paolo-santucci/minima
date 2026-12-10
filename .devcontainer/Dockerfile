FROM docker.io/library/node:22-bookworm
LABEL org.opencontainers.image.source="https://github.com/paolo-santucci/minima"
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
    sudo ca-certificates curl git gh git-filter-repo vim ripgrep openssh-client unzip zip build-essential pkg-config \
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libssl-dev \
    openjdk-17-jdk-headless libgl1 libpulse0 libnss3 libx11-xcb1 libxcb-cursor0 libxkbcommon-x11-0 \
    libvulkan1 mesa-vulkan-drivers xvfb xauth \
    && rm -rf /var/lib/apt/lists/*
RUN echo 'node ALL=(root) NOPASSWD:ALL' > /etc/sudoers.d/node && chmod 0440 /etc/sudoers.d/node \
    && mkdir -p /opt/android-sdk /home/node/.android/avd \
    && chown -R node:node /opt/android-sdk /home/node/.android
RUN npx --yes playwright@1.51.1 install-deps chromium webkit && rm -rf /var/lib/apt/lists/* /root/.npm/_npx
ENV JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk \
    NDK_HOME=/opt/android-sdk/ndk/27.2.12479018 \
    ANDROID_AVD_HOME=/home/node/.android/avd
ENV PATH="/home/node/.cargo/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/android-sdk/emulator:${PATH}"
COPY --chmod=755 setup-android.sh /usr/local/bin/minima-setup-android
COPY --chmod=755 start-emulator.sh /usr/local/bin/minima-emulator
COPY --chmod=755 setup-project.sh /usr/local/bin/minima-setup-project
USER node
RUN curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path \
    && rustup component add rustfmt clippy \
    && rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
WORKDIR /workspaces/minima
