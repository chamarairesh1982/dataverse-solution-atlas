# Dataverse Solution Atlas for VS Code

Inspect any Dynamics 365 / Power Platform Solution `.zip` or unpacked solution folder (`pac solution unpack`) directly inside VS Code — 100% offline.

## Setup & Package (`.vsix`)

```sh
# 1. Build the Web Explorer and sync offline assets into media/
node scripts/build-web.mjs
node scripts/sync-integrations.mjs

# 2. Package into a .vsix for local install or VS Code Marketplace
cd integrations/vscode-extension
npx @vscode/vsce package
```

## Usage
Right-click any `.zip` solution export or unpacked solution folder in the VS Code Explorer and select **"Dataverse Solution Atlas: Inspect Solution Graph & 20 ALM Rules"**.
