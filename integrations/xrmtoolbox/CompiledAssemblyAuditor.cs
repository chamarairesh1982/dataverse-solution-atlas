using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

namespace DataverseSolutionAtlas.XrmToolBox
{
    /// <summary>
    /// Safe static PE/.NET metadata & UTF-16LE user-string (#US) heap auditor for
    /// compiled PluginAssemblies/*.dll inside Managed Dataverse solution ZIPs.
    /// Never invokes Assembly.Load or executes untrusted plugin code.
    /// </summary>
    public static class CompiledAssemblyAuditor
    {
        private static readonly Regex HttpClientRe = new Regex(@"\b(?:HttpClient|WebClient|HttpWebRequest)\b", RegexOptions.Compiled);
        private static readonly Regex ColumnSetRe = new Regex(@"\bColumnSet\b", RegexOptions.Compiled);
        private static readonly Regex SetAllColsRe = new Regex(@"\bset_AllColumns\b", RegexOptions.Compiled);
        private static readonly Regex DynamicsUrlRe = new Regex(@"https?://[a-z0-9-]+\.crm\d*\.dynamics\.com[^\x00-\x1f""'<>\s]{0,120}", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        public static List<Dictionary<string, object>> InspectSolutionZip(byte[] zipBytes)
        {
            var findings = new List<Dictionary<string, object>>();
            if (zipBytes == null || zipBytes.Length < 64) return findings;

            try
            {
                using (var ms = new MemoryStream(zipBytes))
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Read, leaveOpen: false))
                {
                    foreach (var entry in archive.Entries)
                    {
                        if (!entry.FullName.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) continue;
                        if (entry.Length < 64 || entry.Length > 32 * 1024 * 1024) continue;

                        byte[] dllBytes;
                        using (var es = entry.Open())
                        using (var copy = new MemoryStream())
                        {
                            es.CopyTo(copy);
                            dllBytes = copy.ToArray();
                        }

                        InspectDllBytes(dllBytes, entry.FullName.Replace('\\', '/'), findings);
                    }
                }
            }
            catch
            {
                // Tolerate corrupted or non-ZIP payloads cleanly
            }

            return findings;
        }

        private static void InspectDllBytes(byte[] dllBytes, string relPath, List<Dictionary<string, object>> findings)
        {
            var ascii = Encoding.GetEncoding(28591).GetString(dllBytes);

            if (HttpClientRe.IsMatch(ascii))
            {
                findings.Add(new Dictionary<string, object>
                {
                    ["ruleId"] = "SYNC_HTTP_IN_PLUGIN",
                    ["severity"] = "critical",
                    ["category"] = "performance",
                    ["assembly"] = relPath,
                    ["title"] = $"Compiled plugin assembly \"{relPath}\" references System.Net HTTP client",
                    ["summary"] = $"XrmToolBox binary metadata inspection of \"{relPath}\" detected HttpClient/WebClient/HttpWebRequest references without C# source.",
                    ["remediation"] = "Offload outbound HTTP integration to Azure Service Bus, Dataverse Webhook, or an asynchronous Power Automate flow.",
                    ["excerpt"] = "PE/CLI Metadata TypeRef: HttpClient / WebClient"
                });
            }

            if (ColumnSetRe.IsMatch(ascii) && SetAllColsRe.IsMatch(ascii))
            {
                findings.Add(new Dictionary<string, object>
                {
                    ["ruleId"] = "COLUMNSET_ALL_COLUMNS",
                    ["severity"] = "high",
                    ["category"] = "performance",
                    ["assembly"] = relPath,
                    ["title"] = $"Compiled plugin assembly \"{relPath}\" sets ColumnSet.AllColumns",
                    ["summary"] = $"XrmToolBox binary metadata inspection of \"{relPath}\" detected ColumnSet.set_AllColumns (new ColumnSet(true)).",
                    ["remediation"] = "Replace new ColumnSet(true) with an explicit list of required Dataverse column names.",
                    ["excerpt"] = "PE/CLI Metadata MemberRef: ColumnSet::set_AllColumns"
                });
            }

            var utf16 = Encoding.Unicode.GetString(dllBytes);
            var seenUrls = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match m in DynamicsUrlRe.Matches(utf16))
            {
                var url = m.Value;
                if (!seenUrls.Add(url)) continue;
                findings.Add(new Dictionary<string, object>
                {
                    ["ruleId"] = "HARDCODED_ENVIRONMENT_URL",
                    ["severity"] = "critical",
                    ["category"] = "alm",
                    ["assembly"] = relPath,
                    ["title"] = $"Hardcoded Dynamics 365 environment URL inside compiled DLL ({relPath})",
                    ["summary"] = $"UTF-16LE user string heap of \"{relPath}\" embeds \"{url}\". Promoting across Dev -> Test -> Prod will route traffic to the wrong environment.",
                    ["remediation"] = "Read the target URL from a Dataverse Environment Variable or Plugin Unsecure/Secure Configuration.",
                    ["excerpt"] = url
                });
            }
        }
    }
}
