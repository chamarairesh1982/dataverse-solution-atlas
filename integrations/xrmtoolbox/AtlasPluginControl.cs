using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Crm.Sdk.Messages;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;
using XrmToolBox.Extensibility;

namespace DataverseSolutionAtlas.XrmToolBox
{
    public class AtlasPluginControl : PluginControlBase
    {
        private ToolStrip _toolStrip;
        private ToolStripButton _btnLoadSolutions;
        private ToolStripComboBox _cmbSolutions;
        private ToolStripButton _btnQuickScan;
        private ToolStripButton _btnAnalyze;
        private ToolStripButton _btnOpenZip;
        private ToolStripButton _btnOpenWiki;
        private ToolStripLabel _lblStatus;
        private WebView2 _webView;
        private bool _webReady;
        private string _pendingHostJson;
        private readonly List<SolutionItem> _solutions = new List<SolutionItem>();
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        private sealed class SolutionItem
        {
            public Guid SolutionId { get; set; }
            public string UniqueName { get; set; }
            public string FriendlyName { get; set; }
            public string Version { get; set; }
            public bool IsManaged { get; set; }

            public override string ToString()
            {
                var layer = IsManaged ? "Managed" : "Unmanaged";
                return $"{FriendlyName} ({UniqueName} v{Version} · {layer})";
            }
        }

        public AtlasPluginControl()
        {
            InitializeUi();
            Load += async (s, e) => await InitializeWebViewAsync();
        }

        private void InitializeUi()
        {
            SuspendLayout();

            _toolStrip = new ToolStrip { GripStyle = ToolStripGripStyle.Hidden, RenderMode = ToolStripRenderMode.System };

            _btnLoadSolutions = new ToolStripButton("Load Solutions") { DisplayStyle = ToolStripItemDisplayStyle.Text };
            _btnLoadSolutions.Click += (s, e) => ExecuteMethod(LoadSolutionsFromOrg);

            _cmbSolutions = new ToolStripComboBox
            {
                DropDownStyle = ComboBoxStyle.DropDownList,
                AutoSize = false,
                Width = 360
            };

            _btnQuickScan = new ToolStripButton("Quick Live Scan (<5s)")
            {
                DisplayStyle = ToolStripItemDisplayStyle.Text,
                ToolTipText = "Audit live Dataverse metadata (Plugin Steps, Flows, JS WebResources, Env Vars, Active Layers) in <5s without ExportSolutionRequest timeouts."
            };
            _btnQuickScan.Click += (s, e) => ExecuteMethod(QuickLiveScanSelectedSolution);

            _btnAnalyze = new ToolStripButton("Full Export (29 Rules)") { DisplayStyle = ToolStripItemDisplayStyle.Text };
            _btnAnalyze.Click += (s, e) => ExecuteMethod(AnalyzeSelectedSolution);

            _btnOpenZip = new ToolStripButton("Open Local .zip") { DisplayStyle = ToolStripItemDisplayStyle.Text };
            _btnOpenZip.Click += (s, e) => OpenLocalZipFile();

            _btnOpenWiki = new ToolStripButton("Wiki") { DisplayStyle = ToolStripItemDisplayStyle.Text };
            _btnOpenWiki.Click += (s, e) => Process.Start(new ProcessStartInfo("https://github.com/chamarairesh1982/dataverse-solution-atlas/blob/main/docs/wiki/Home.md") { UseShellExecute = true });

            _lblStatus = new ToolStripLabel("Connect to Dataverse and click 'Load Solutions' (or 'Open Local .zip').")
            {
                ForeColor = Color.DimGray
            };

            _toolStrip.Items.AddRange(new ToolStripItem[]
            {
                _btnLoadSolutions,
                new ToolStripSeparator(),
                _cmbSolutions,
                _btnQuickScan,
                _btnAnalyze,
                new ToolStripSeparator(),
                _btnOpenZip,
                _btnOpenWiki,
                new ToolStripSeparator(),
                _lblStatus
            });

            _webView = new WebView2 { Dock = DockStyle.Fill };

            Controls.Add(_webView);
            Controls.Add(_toolStrip);
            Size = new Size(1280, 800);
            ResumeLayout(false);
            PerformLayout();
        }

        private async System.Threading.Tasks.Task InitializeWebViewAsync()
        {
            try
            {
                var userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "DataverseSolutionAtlas",
                    "WebView2"
                );
                var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await _webView.EnsureCoreWebView2Async(env);

                _webView.CoreWebView2.WebMessageReceived += (s, args) =>
                {
                    if (args.WebMessageAsJson != null && args.WebMessageAsJson.Contains("dataverse-atlas:ready"))
                    {
                        _webReady = true;
                        if (!string.IsNullOrEmpty(_pendingHostJson))
                        {
                            var msg = _pendingHostJson;
                            _pendingHostJson = null;
                            _webView.CoreWebView2.PostWebMessageAsJson(msg);
                        }
                    }
                };

                var pluginDir = Path.GetDirectoryName(typeof(AtlasPluginControl).Assembly.Location) ?? AppDomain.CurrentDomain.BaseDirectory;
                var wwwroot = Path.Combine(pluginDir, "wwwroot");

                if (Directory.Exists(wwwroot) && File.Exists(Path.Combine(wwwroot, "index.html")))
                {
                    _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                        "atlas.local",
                        wwwroot,
                        CoreWebView2HostResourceAccessKind.Allow
                    );
                    _webView.CoreWebView2.Navigate("https://atlas.local/index.html");
                }
                else
                {
                    _webView.CoreWebView2.Navigate("https://dataverse-solution-atlas.web.app/");
                }
            }
            catch (Exception ex)
            {
                _lblStatus.Text = "WebView2 Runtime required: " + ex.Message;
            }
        }

        private void PostToWebView(object payload)
        {
            var json = _json.Serialize(payload);
            if (_webReady && _webView?.CoreWebView2 != null)
            {
                _webView.CoreWebView2.PostWebMessageAsJson(json);
            }
            else
            {
                _pendingHostJson = json;
            }
        }

        private void LoadSolutionsFromOrg()
        {
            WorkAsync(new WorkAsyncInfo
            {
                Message = "Loading Dataverse solutions…",
                Work = (worker, args) =>
                {
                    var q = new QueryExpression("solution")
                    {
                        ColumnSet = new ColumnSet("uniquename", "friendlyname", "version", "ismanaged")
                    };
                    q.Criteria.AddCondition("isvisible", ConditionOperator.Equal, true);
                    q.AddOrder("friendlyname", OrderType.Ascending);

                    var resp = Service.RetrieveMultiple(q);
                    args.Result = resp.Entities.Select(e => new SolutionItem
                    {
                        SolutionId = e.Id,
                        UniqueName = e.GetAttributeValue<string>("uniquename") ?? "",
                        FriendlyName = e.GetAttributeValue<string>("friendlyname") ?? e.GetAttributeValue<string>("uniquename") ?? "",
                        Version = e.GetAttributeValue<string>("version") ?? "1.0.0.0",
                        IsManaged = e.GetAttributeValue<bool>("ismanaged")
                    }).ToList();
                },
                PostWorkCallBack = args =>
                {
                    if (args.Error != null)
                    {
                        MessageBox.Show(this, args.Error.Message, "Failed to load solutions", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    _solutions.Clear();
                    _cmbSolutions.Items.Clear();
                    var list = args.Result as List<SolutionItem> ?? new List<SolutionItem>();
                    _solutions.AddRange(list);
                    foreach (var s in _solutions) _cmbSolutions.Items.Add(s);
                    if (_cmbSolutions.Items.Count > 0) _cmbSolutions.SelectedIndex = 0;
                    _lblStatus.Text = $"Loaded {_solutions.Count} visible solutions from {ConnectionDetail?.WebApplicationUrl}.";
                }
            });
        }

        private void QuickLiveScanSelectedSolution()
        {
            var selected = _cmbSolutions.SelectedItem as SolutionItem;
            if (selected == null)
            {
                MessageBox.Show(this, "Click 'Load Solutions' and select a solution first.", "No Solution Selected", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            WorkAsync(new WorkAsyncInfo
            {
                Message = $"Quick Live Metadata Scan on {selected.UniqueName} (zero export)…",
                Work = (worker, args) =>
                {
                    var scan = LiveMetadataScanner.ScanSolution(
                        Service,
                        selected.SolutionId,
                        selected.UniqueName,
                        selected.FriendlyName,
                        selected.Version,
                        selected.IsManaged
                    );
                    args.Result = new
                    {
                        type = "dataverse-atlas:load-zip",
                        fileName = $"{selected.UniqueName}_live_{selected.Version}.zip",
                        base64Zip = Convert.ToBase64String(scan.ZipBytes),
                        activeLayers = scan.ActiveLayers,
                        sourceNote = $"XrmToolBox Quick Live Scan ({scan.StepCount} steps · {scan.WorkflowCount} flows/workflows · {scan.WebResourceCount} JS · {scan.EnvVarCount} env vars · {scan.ActiveLayers.Count} active layers)"
                    };
                },
                PostWorkCallBack = args =>
                {
                    if (args.Error != null)
                    {
                        MessageBox.Show(this, args.Error.Message, "Quick Live Scan Failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    PostToWebView(args.Result);
                    _lblStatus.Text = $"Quick Live Scan complete for {selected.UniqueName} v{selected.Version}.";
                }
            });
        }

        private void AnalyzeSelectedSolution()
        {
            var selected = _cmbSolutions.SelectedItem as SolutionItem;
            if (selected == null)
            {
                MessageBox.Show(this, "Click 'Load Solutions' and select a solution first.", "No Solution Selected", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            WorkAsync(new WorkAsyncInfo
            {
                Message = $"Exporting {selected.UniqueName} & checking Active Unmanaged Layers…",
                Work = (worker, args) =>
                {
                    var exportReq = new ExportSolutionRequest
                    {
                        SolutionName = selected.UniqueName,
                        Managed = selected.IsManaged
                    };
                    var exportResp = (ExportSolutionResponse)Service.Execute(exportReq);
                    var zipBytes = exportResp.ExportSolutionFile;

                    var activeLayers = new List<Dictionary<string, object>>();
                    if (selected.IsManaged)
                    {
                        try
                        {
                            var layerQuery = new QueryExpression("msdyn_componentlayer")
                            {
                                ColumnSet = new ColumnSet("msdyn_name", "msdyn_solutioncomponentname", "msdyn_componentid", "msdyn_order"),
                                TopCount = 250
                            };
                            layerQuery.Criteria.AddCondition("msdyn_solutionname", ConditionOperator.Equal, "Active");
                            var layers = Service.RetrieveMultiple(layerQuery);
                            foreach (var l in layers.Entities)
                            {
                                activeLayers.Add(new Dictionary<string, object>
                                {
                                    ["msdyn_name"] = l.GetAttributeValue<string>("msdyn_name") ?? "",
                                    ["msdyn_solutioncomponentname"] = l.GetAttributeValue<string>("msdyn_solutioncomponentname") ?? "Component",
                                    ["msdyn_componentid"] = l.GetAttributeValue<Guid>("msdyn_componentid").ToString()
                                });
                            }
                        }
                        catch
                        {
                            // Tolerate environments without msdyn_componentlayer read privilege
                        }
                    }

                    var compiledDllFindings = CompiledAssemblyAuditor.InspectSolutionZip(zipBytes);

                    args.Result = new
                    {
                        type = "dataverse-atlas:load-zip",
                        fileName = $"{selected.UniqueName}_{selected.Version}.zip",
                        base64Zip = Convert.ToBase64String(zipBytes),
                        activeLayers,
                        compiledDllFindings,
                        sourceNote = $"XrmToolBox ({ConnectionDetail?.ConnectionName ?? "Dataverse"} · {activeLayers.Count} active layers · {compiledDllFindings.Count} DLL checks)"
                    };
                },
                PostWorkCallBack = args =>
                {
                    if (args.Error != null)
                    {
                        MessageBox.Show(this, args.Error.Message, "Export Failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    PostToWebView(args.Result);
                    _lblStatus.Text = $"Analyzed {selected.UniqueName} v{selected.Version} locally inside XrmToolBox.";
                }
            });
        }

        private void OpenLocalZipFile()
        {
            using (var dlg = new OpenFileDialog
            {
                Title = "Select Dynamics 365 / Power Platform Solution .zip",
                Filter = "Dataverse Solution ZIP (*.zip)|*.zip"
            })
            {
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                var bytes = File.ReadAllBytes(dlg.FileName);
                var name = Path.GetFileName(dlg.FileName);
                var compiledDllFindings = CompiledAssemblyAuditor.InspectSolutionZip(bytes);
                PostToWebView(new
                {
                    type = "dataverse-atlas:load-zip",
                    fileName = name,
                    base64Zip = Convert.ToBase64String(bytes),
                    compiledDllFindings,
                    sourceNote = $"XrmToolBox Local File: {name} ({compiledDllFindings.Count} DLL checks)"
                });
                _lblStatus.Text = $"Loaded local file: {name}";
            }
        }
    }
}
