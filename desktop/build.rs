fn link_clang_rt() {
    use std::path::PathBuf;
    use std::process::Command;

    let Ok(output) = Command::new("clang").arg("-print-resource-dir").output() else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let resource_dir = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let lib_dir = PathBuf::from(resource_dir).join("lib/darwin");
    if lib_dir.join("libclang_rt.osx.a").is_file() {
        println!("cargo:rustc-link-search=native={}", lib_dir.display());
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
}

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=Info.plist");
        link_clang_rt();
    }
    tauri_build::build();
}
