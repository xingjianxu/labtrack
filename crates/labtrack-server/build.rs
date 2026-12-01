use std::{env, process::Command};

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8(output.stdout).unwrap().trim().to_owned())
}

fn main() {
    println!("cargo:rerun-if-env-changed=LABTRACK_BUILD_SHA");
    println!("cargo:rerun-if-changed=../../migrations");
    let sha = env::var("LABTRACK_BUILD_SHA").unwrap_or_else(|_| {
        let mut refs = vec!["HEAD".to_owned()];
        refs.extend(git(&["symbolic-ref", "--quiet", "HEAD"]));
        refs.push("packed-refs".to_owned());
        for name in refs {
            if let Some(path) = git(&["rev-parse", "--path-format=absolute", "--git-path", &name]) {
                println!("cargo:rerun-if-changed={path}");
            }
        }
        git(&["rev-parse", "HEAD"]).expect("请在 Git 检出中构建或设置 LABTRACK_BUILD_SHA")
    });
    assert!(
        sha.len() == 40 && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        "LABTRACK_BUILD_SHA 必须为完整 Git 提交 SHA"
    );
    println!("cargo:rustc-env=LABTRACK_BUILD_SHA={sha}");
}
