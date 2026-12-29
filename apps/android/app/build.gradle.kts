plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.serialization)
}

/**
 * What a published build is told of itself, as `-P` properties
 * (`bin/release-android`): its version, its build number and the feed it
 * follows. A build made by hand is told nothing, so it keeps the version
 * below and never replaces itself with a published one.
 */
val kbVersion = providers.gradleProperty("kbVersion")
val kbBuild = providers.gradleProperty("kbBuild")
val kbFeed = providers.gradleProperty("kbFeed")

/** The key published builds are signed with. Android installs an update only when its key is the installed app's. */
val keystore = providers.environmentVariable("KB_ANDROID_KEYSTORE_FILE")
val keystorePassword = providers.environmentVariable("KB_ANDROID_KEYSTORE_PASSWORD")

android {
    namespace = "app.kb.capture"
    // Held to the SDK `nix/android-shell.nix` composes: the store path is
    // read-only, so AGP cannot fetch a platform or build-tools it lacks.
    compileSdk = 36
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "app.kb.capture"
        minSdk = 26
        targetSdk = 36
        versionCode = kbBuild.map { it.toInt() }.getOrElse(2)
        versionName = kbVersion.getOrElse("0.2.0")
        buildConfigField("String", "FEED", "\"${kbFeed.getOrElse("")}\"")
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (keystore.isPresent) {
            create("published") {
                storeFile = file(keystore.get())
                storePassword = keystorePassword.get()
                keyAlias = "kb"
                keyPassword = keystorePassword.get()
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("published")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.isIncludeAndroidResources = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

/**
 * kb's design system, as the web UI defines it, put beside the shell's page
 * (`assets/public/design-system.css`) at build time: the shell styles itself
 * with the UI's own custom properties and keeps no copy of them.
 */
abstract class KbDesignSystem : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val source: RegularFileProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val target = outputDir.get().asFile.resolve("public")
        target.mkdirs()
        source.get().asFile.copyTo(target.resolve("design-system.css"), overwrite = true)
    }
}

val kbDesignSystem =
    tasks.register<KbDesignSystem>("kbDesignSystem") {
        source.set(rootProject.layout.projectDirectory.file("../../packages/app/ui/src/design-system.css"))
    }

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(kbDesignSystem, KbDesignSystem::outputDir)
    }
}

/**
 * The Android framework jars Robolectric runs the tests on. Robolectric would
 * download them from Maven Central while a test runs, outside Gradle's cache,
 * so one throttled request failed the run. They are a configuration instead,
 * resolved and cached by Gradle like every other dependency, copied to one
 * directory, and Robolectric runs offline on that directory.
 */
val robolectricRuntime: Configuration by configurations.creating { isTransitive = false }

val robolectricJars =
    tasks.register<Sync>("robolectricJars") {
        from(robolectricRuntime)
        into(layout.buildDirectory.dir("robolectric-jars"))
    }

tasks.withType<Test>().configureEach {
    val jars = robolectricJars.map { it.destinationDir }
    inputs.files(robolectricJars).withPropertyName("robolectricJars").withPathSensitivity(PathSensitivity.NAME_ONLY)
    systemProperty("robolectric.offline", "true")
    jvmArgumentProviders.add(CommandLineArgumentProvider { listOf("-Drobolectric.dependency.dir=${jars.get().absolutePath}") })
}

dependencies {
    implementation(libs.capacitor.core)
    implementation(libs.androidx.core)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.activity)
    implementation(libs.lifecycle.runtime)
    implementation(libs.work.runtime)
    implementation(libs.serialization.json)
    implementation(libs.coroutines.android)

    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.work.testing)
    robolectricRuntime(libs.robolectric.android.all)
}
