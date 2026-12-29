# Inspect a failed browser run

Ordinary CI reports test file locations, attempts, skips and timings in the job summary.
If the test command fails before the reporter writes a summary, the workflow
reports the failed step and exit code. It discards raw console text and disables
automatic recordings. Local runs are unchanged.
Staging and production smoke tests never use diagnostic mode.

## One-time setup by the maintainer

1. Install [age](https://github.com/FiloSottile/age) on the Mac with `brew install age`.
2. In a private terminal with clipboard history and sharing disabled, run
   `age-keygen -pq=false | pbcopy` with current age. This uses the classic
   format supported by the Ubuntu runner. Older versions without the flag
   generate classic keys by default. The terminal shows the public recipient.
3. Use **TuneTrees-Diagnostics**, a separate maintainer-only 1Password vault.
   Exclude all service accounts, including the one used for provisioning in
   #331. Move any existing **TuneTrees CI diagnostics** note there with its
   original key so archived reports remain readable. Do not leave a copy
   in the provisioning vault.
   For a new setup, create a Secure Note named **TuneTrees CI diagnostics**.
   Paste into a concealed field named `identity`, retaining only the single
   `AGE-SECRET-KEY-1…` line. Save and clear the clipboard with `pbcopy </dev/null`.
   Keep the identity out of GitHub, service accounts, files and chat.
4. Put only the public `age1…` line in `config/ci-diagnostics.agepub`.
   Review and commit that file. Treat changes to it as changes to who can
   read reports. Without a valid recipient, the diagnostic run stops early.

## Collect and open

Run **CI - Tests** manually on `main` with **Diagnostics only** checked.
This reruns the browser suites with disposable credentials against local CI
services. It skips staging and promotion. Only encrypted bundles are uploaded.
If setup fails early, the bundle can contain only the logs available at that point.
Download within one day and unzip the GitHub wrappers into separate folders.

From a trusted TuneTrees checkout in a personal terminal without a service
account, run the following with the downloaded paths from one trusted run.
The helper requests 1Password access and merges available blob reports.

```sh
python3 -ISB scripts/open-ci-diagnostics.py --open ~/Downloads/diagnostics-*/diagnostics.tar.gz.age
```

Omit `--open` to skip starting a local report viewer. Keep the decrypted
directory private and delete it after review, including after a partial failure.
Treat reports as sensitive even with disposable accounts. Anyone with the
public key can encrypt a file, so verify the source before opening it.
