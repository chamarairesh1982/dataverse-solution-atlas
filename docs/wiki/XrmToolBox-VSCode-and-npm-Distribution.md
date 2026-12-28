# 7. XrmToolBox Plugin, VS Code Extension & npm Distribution

**Dataverse Solution Atlas (`v1.4.2`)** uses a **single zero-dependency core engine** to power every Dynamics 365 & Power Platform distribution channel: Web Explorer, CLI/npm, XrmToolBox (WebView2), VS Code Extension, GitHub Actions, and Read-Only MCP.

[← Back to Wiki Home](Home.md)

---

## Live Official Distribution Channels

| Channel | Live Listing / Install Command |
| --- | --- |
| **Visual Studio Code Marketplace** | https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode <br> `code --install-extension ChamaraIresh.dataverse-solution-atlas-vscode` |
| **NuGet.org (XrmToolBox Plugin)** | https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox <br> *(XrmToolBox Tool Library listing pending final review)* |
| **Web Explorer (Firebase Hosting)** | https://dataverse-solution-atlas.web.app/ |
| **Remote HTTP MCP (Cloudflare Workers)** | `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp` |
| **GitHub Releases (Direct `.nupkg` / `.vsix` / `.tgz`)** | https://github.com/chamarairesh1982/dataverse-solution-atlas/releases/latest |

---

## 1. XrmToolBox Plugin (`integrations/xrmtoolbox/`)

The C# WinForms plugin (`DataverseSolutionAtlas.XrmToolBox`, `.NET Framework 4.8`) embeds the full offline Web Explorer inside **Microsoft Edge WebView2** and connects directly to XrmToolBox's authenticated `IOrganizationService`:

- **One-Click Solution Export & Parse:** Lists all visible solutions from your connected Dataverse org, runs `ExportSolutionRequest` inside `WorkAsync`, and streams the ZIP bytes directly into WebView2 via `dataverse-atlas:load-zip` — **100% offline inside corporate firewalls**.
- **Live Active Unmanaged Layer Detection (Rule #20):** Automatically queries `msdyn_componentlayer` (`msdyn_solutionname eq 'Active'`) for Managed solutions and passes overrides into `Other/ActiveLayers.json` so **Rule #20 (`UNMANAGED_ACTIVE_LAYER_OVERRIDE`)** fires with `RemoveActiveCustomizations` Fix Recipes.

### Build & Sideload into XrmToolBox

```powershell
# 1. Build static Web Explorer bundle & sync into integrations/xrmtoolbox/wwwroot/
node scripts/build-web.mjs
node scripts/sync-integrations.mjs

# 2. Compile the C# XrmToolBox plugin (.NET Framework 4.8)
dotnet build integrations/xrmtoolbox/DataverseSolutionAtlas.XrmToolBox.csproj -c Release

# 3. Copy bin\Release\net48\DataverseSolutionAtlas.XrmToolBox.dll + offline wwwroot/ into XrmToolBox Plugins folder:
# %APPDATA%\MscrmTools\XrmToolBox\Plugins\
```

### Automated Passwordless Publishing (OIDC Trusted Publishing)

Every GitHub Release automatically runs [`.github/workflows/publish-packages.yml`](../../.github/workflows/publish-packages.yml) to build, run all 23 test suites, and publish with **zero stored API keys or PATs**:
- **NuGet.org (`Chamara`):** Uses `NuGet/login@v1` (OIDC) → `dotnet nuget push ... --skip-duplicate`
- **Visual Studio Code Marketplace (`ChamaraIresh`):** Uses `npx -y @vscode/vsce publish --packagePath ... --oidc --skip-duplicate`

Manual local pack command (optional):

```powershell
dotnet pack integrations/xrmtoolbox/DataverseSolutionAtlas.XrmToolBox.csproj -c Release -p:NuspecFile=DataverseSolutionAtlas.XrmToolBox.nuspec -o ./release-packages
```

---

## 2. VS Code Extension (`integrations/vscode-extension/`)

Install directly from Visual Studio Code Marketplace:

```sh
code --install-extension ChamaraIresh.dataverse-solution-atlas-vscode
```

Or open the Extensions sidebar in VS Code and search **`Dataverse Solution Atlas`**. Right-click any Dynamics 365 `.zip` export or unpacked solution folder (`pac solution unpack`) in VS Code Explorer and select **"Dataverse Solution Atlas: Inspect Solution Graph & 20 ALM Rules"** to launch the offline Webview Explorer inside VS Code.

```sh
# Sync offline assets into integrations/vscode-extension/media/ and package .vsix
node scripts/build-web.mjs
node scripts/sync-integrations.mjs
cd integrations/vscode-extension
npx @vscode/vsce package
```

---

## 3. npm CLI Distribution (`npx dataverse-solution-atlas`)

`package.json` includes a lean `"files"` whitelist (~80 KB tarball, **zero dependencies**):

```sh
# Verify exact npm tarball contents
npm pack --dry-run

# Publish to npmjs.com (once logged in with `npm login`)
npm publish --access public
```

Once published, anyone can run:

```sh
npx dataverse-solution-atlas build --source ./MySolution.zip --out ./atlas-out
npx dataverse-solution-atlas audit --atlas ./atlas-out/atlas.json --fail-on critical
```

---

## 4. Universal Host Bridge Protocol (`window.postMessage` / WebView2)

Any custom desktop/IDE host (XrmToolBox, VS Code, Electron, internal portal) can embed `dist/index.html` and communicate over a tiny 3-message JSON protocol:

| Direction | Message `type` | Payload |
| --- | --- | --- |
| Explorer → Host | `dataverse-atlas:ready` | `{ type: "dataverse-atlas:ready", version: "1.4.0" }` |
| Host → Explorer | `dataverse-atlas:load-zip` | `{ type: "dataverse-atlas:load-zip", fileName, base64Zip, activeLayers?, sourceNote? }` |
| Host → Explorer | `dataverse-atlas:load-atlas` | `{ type: "dataverse-atlas:load-atlas", atlas, sourceNote? }` |

---

[← Back to Wiki Home](Home.md)
