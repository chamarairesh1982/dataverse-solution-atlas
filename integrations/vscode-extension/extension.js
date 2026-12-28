/**
 * Zero-dependency VS Code Extension for Dataverse Solution Atlas.
 * Right-click any Dynamics 365 Solution `.zip` or unpacked solution folder in VS Code
 * Explorer to inspect its citation-pinned knowledge graph & 20 ALM rules offline.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function buildWebviewHtml(webview, mediaDir, nonce) {
  const indexPath = path.join(mediaDir, 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');
  const toUri = (rel) => webview.asWebviewUri(require('vscode').Uri.file(path.join(mediaDir, rel))).toString();

  html = html
    .replace(/href="\.\/styles\.css(?:\?v=[^"]*)?"/, `href="${toUri('styles.css')}"`)
    .replace(/src="\.\/app\.js(?:\?v=[^"]*)?"/, `nonce="${nonce}" src="${toUri('app.js')}"`);

  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}'; img-src ${webview.cspSource} data:; connect-src ${webview.cspSource} https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev;">`;
  return html.replace('<head>', `<head>\n  ${csp}`);
}

function activate(context) {
  const vscode = require('vscode');

  const cmd = vscode.commands.registerCommand('dataverseAtlas.inspectSolution', async (uri) => {
    try {
      let targetPath = uri?.fsPath;
      if (!targetPath) {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: 'Inspect with Dataverse Solution Atlas',
          filters: { 'Dataverse Solution ZIP': ['zip'] },
        });
        if (!picked || !picked[0]) return;
        targetPath = picked[0].fsPath;
      }

      const mediaDir = path.join(context.extensionPath, 'media');
      if (!fs.existsSync(path.join(mediaDir, 'index.html'))) {
        vscode.window.showErrorMessage(
          'Missing bundled Web Explorer media/. Run `node scripts/build-web.mjs && node scripts/sync-integrations.mjs` first.'
        );
        return;
      }

      const stat = fs.statSync(targetPath);
      const label = path.basename(targetPath);
      const panel = vscode.window.createWebviewPanel(
        'dataverseSolutionAtlas',
        `Atlas: ${label}`,
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.file(mediaDir)] }
      );

      const nonce = String(Date.now());
      panel.webview.html = buildWebviewHtml(panel.webview, mediaDir, nonce);

      let payloadPromise;
      if (stat.isFile() && targetPath.toLowerCase().endsWith('.zip')) {
        const base64Zip = fs.readFileSync(targetPath).toString('base64');
        payloadPromise = Promise.resolve({
          type: 'dataverse-atlas:load-zip',
          fileName: label,
          base64Zip,
          sourceNote: `VS Code Workspace ZIP: ${label}`,
        });
      } else {
        const repoRoot = path.resolve(context.extensionPath, '..', '..');
        const graphModUrl = pathToFileURL(path.join(repoRoot, 'src', 'parser', 'build-graph.mjs')).href;
        payloadPromise = import(graphModUrl).then(async ({ buildSolutionAtlasFromPath }) => ({
          type: 'dataverse-atlas:load-atlas',
          atlas: await buildSolutionAtlasFromPath(targetPath),
          sourceNote: `VS Code Workspace Folder: ${label}`,
        }));
      }

      panel.webview.onDidReceiveMessage(async (msg) => {
        if (msg?.type === 'dataverse-atlas:ready') {
          const payload = await payloadPromise;
          panel.webview.postMessage(payload);
        }
      });
    } catch (err) {
      vscode.window.showErrorMessage(`Dataverse Solution Atlas error: ${err.message}`);
    }
  });

  context.subscriptions.push(cmd);
}

function deactivate() {}

module.exports = { activate, deactivate };
