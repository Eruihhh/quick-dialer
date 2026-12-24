plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.quickdial"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.quickdial"
        minSdk = 26
        targetSdk = 34
        versionCode = 6
        versionName = "2.0.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
