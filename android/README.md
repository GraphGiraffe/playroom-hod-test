# ХОД 0.2.8 — сборка Android APK на Linux x86-64

Пример для Ubuntu с пакетами OpenJDK 21. Выполняйте из распакованной папки. Для первой сборки нужен интернет.

    sudo apt update
    sudo apt install openjdk-21-jdk unzip curl openssl
    export JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
    "$JAVA_HOME/bin/java" -version

Если активна другая Java, укажите в JAVA_HOME каталог установленной JDK 21. Установите Gradle 8.13:

    mkdir -p "$HOME/.local/opt"
    curl -fL https://services.gradle.org/distributions/gradle-8.13-bin.zip -o /tmp/gradle-8.13-bin.zip
    unzip -q /tmp/gradle-8.13-bin.zip -d "$HOME/.local/opt"
    export PATH="$HOME/.local/opt/gradle-8.13/bin:$JAVA_HOME/bin:$PATH"

Скачайте Android Command-line Tools для Linux со страницы https://developer.android.com/studio#command-line-tools-only и сохраните ZIP как /tmp/android-cli.zip. Для новой установки:

    export ANDROID_HOME="$HOME/Android/Sdk"
    mkdir -p "$ANDROID_HOME/cmdline-tools"
    staging=$(mktemp -d)
    unzip -q /tmp/android-cli.zip -d "$staging"
    mv "$staging/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
    export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
    sdkmanager --licenses
    sdkmanager "platforms;android-36" "build-tools;35.0.1" "platform-tools"

Если SDK уже установлен, используйте его каталог. Переменные окружения нужны в терминале сборки. Gradle сам скачает Android Gradle Plugin 8.10.1 и зависимости из репозиториев, перечисленных в settings.gradle.

    ./build.sh /абсолютный/путь/к/файлу-паролю.txt
    adb install -r app/build/outputs/apk/release/app-release.apk

Ключ и пароль хранилища находятся в signing/release.enc. Файл разблокировки передаётся отдельно. Скрипт расшифровывает ключ во временный каталог и проверяет SHA-256 сертификата готового APK. Для установки включите отладку по USB и подтвердите доступ на устройстве.

В app/src/main/java — код Android-оболочки, в res — ресурсы, в AndroidManifest.xml — точки входа и разрешения. Оболочка открывает опубликованную PWA. Для её первого запуска нужен интернет.

Для сборки из репозитория задайте HOD_SIGNING_ARCHIVE с абсолютным путём к signing/release.enc из закрытого комплекта.
