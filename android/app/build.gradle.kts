plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
val ksPass = System.getenv("ANDROID_KEYSTORE_PASS")
val ksAlias = System.getenv("ANDROID_KEY_ALIAS")
val keyPass = System.getenv("ANDROID_KEY_PASS")
val hasFixedSigning = !ksPath.isNullOrBlank() &&
    !ksPass.isNullOrBlank() &&
    !ksAlias.isNullOrBlank() &&
    !keyPass.isNullOrBlank() &&
    file(ksPath).exists()

android {
    namespace = "com.quickdial"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.quickdial"
        minSdk = 26
        targetSdk = 34
        versionCode = 11
        versionName = "3.2.0"
    }

    signingConfigs {
        if (hasFixedSigning) {
            create("fixed") {
                storeFile = file(ksPath!!)
                storePassword = ksPass
                keyAlias = ksAlias
                keyPassword = keyPass
            }
        }
    }

    buildTypes {
        getByName("debug") {
            if (hasFixedSigning) {
                signingConfig = signingConfigs.getByName("fixed")
            }
        }
        release {
            isMinifyEnabled = false
            if (hasFixedSigning) {
                signingConfig = signingConfigs.getByName("fixed")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

// 故意不引入任何 androidx 依赖：纯 framework API，构建最省事、包体最小
dependencies {
}
