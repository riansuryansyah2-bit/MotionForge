plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.motionforge.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.motionforge.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 3
        versionName = "1.1-stage2-fixed"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}


dependencies {
    implementation("androidx.webkit:webkit:1.15.0")
}
