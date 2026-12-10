plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 固定签名：Actions 用 Secrets 还原 keystore 后注入；本地没有 keystore 时自动退回默认调试签名
val ksFile = file(System.getenv("HEARTLINK_KEYSTORE_FILE") ?: "keystore/heartlink.jks")
val hasKeystore = ksFile.exists()
val buildNum = (System.getenv("BUILD_NUMBER") ?: "1").toInt()

android {
    namespace = "com.aai.heartlink"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aai.heartlink"
        minSdk = 24
        targetSdk = 36
        versionCode = 100 + buildNum
        versionName = "1.0." + buildNum
    }

    if (hasKeystore) {
        signingConfigs {
            create("heartlink") {
                storeFile = ksFile
                storePassword = System.getenv("HEARTLINK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("HEARTLINK_KEY_ALIAS")
                keyPassword = System.getenv("HEARTLINK_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasKeystore) signingConfig = signingConfigs.getByName("heartlink")
        }
        debug {
            isMinifyEnabled = false
            if (hasKeystore) signingConfig = signingConfigs.getByName("heartlink")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        viewBinding = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("androidx.webkit:webkit:1.12.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
}
