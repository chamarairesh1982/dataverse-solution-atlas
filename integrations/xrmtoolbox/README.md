# Dataverse Solution Atlas for XrmToolBox

Native **XrmToolBox** plugin hosting the full zero-dependency **Dataverse Solution Atlas** offline inside **Microsoft Edge WebView2** — connected directly to your authenticated XrmToolBox Dataverse environment.

## Key Features
- **One-Click Solution Analysis:** Uses XrmToolBox's authenticated `IOrganizationService` (`ExportSolutionRequest`) to export and parse any Managed or Unmanaged solution 100% locally in memory.
- **Live Active Unmanaged Layer Detection (Rule #20):** Queries `msdyn_componentlayer` for unmanaged `Active` overrides sitting on top of Managed solutions in Test/UAT/Prod and feeds them directly into `UNMANAGED_ACTIVE_LAYER_OVERRIDE` with `RemoveActiveCustomizations` Fix Recipes.
- **100% Offline Inside Corporate Firewalls:** Bundles the compiled static `wwwroot/` Web Explorer assets via `SetVirtualHostNameToFolderMapping("atlas.local", ...)` — zero external network calls required.

## Build & Sideload Locally

```powershell
# 1. Build the static Web Explorer bundle & sync into integrations/xrmtoolbox/wwwroot/
node scripts/build-web.mjs
node scripts/sync-integrations.mjs

# 2. Build the C# XrmToolBox plugin (.NET Framework 4.8)
dotnet build integrations/xrmtoolbox/DataverseSolutionAtlas.XrmToolBox.csproj -c Release

# 3. Sideload into XrmToolBox Plugins folder:
# Copy bin\Release\net48\DataverseSolutionAtlas.XrmToolBox.dll and wwwroot\ into:
# %APPDATA%\MscrmTools\XrmToolBox\Plugins\
```

## Publish to the XrmToolBox Tool Library (NuGet.org)

```powershell
nuget pack integrations/xrmtoolbox/DataverseSolutionAtlas.XrmToolBox.nuspec -OutputDirectory ./nupkg
nuget push ./nupkg/DataverseSolutionAtlas.XrmToolBox.1.4.0.nupkg <NUGET_API_KEY> -Source https://api.nuget.org/v3/index.json
```
