using System.ComponentModel.Composition;
using XrmToolBox.Extensibility;
using XrmToolBox.Extensibility.Interfaces;

namespace DataverseSolutionAtlas.XrmToolBox
{
    [Export(typeof(IXrmToolBoxPlugin)),
     ExportMetadata("Name", "Dataverse Solution Atlas"),
     ExportMetadata("Description", "Citation-first Solution Knowledge Graph, Blast-Radius Explorer, Nested .msapp Analyzer & 20-Rule ALM/Active-Layer Auditor."),
     ExportMetadata("SmallImageBase64", ""),
     ExportMetadata("BigImageBase64", ""),
     ExportMetadata("BackgroundColor", "#0b1120"),
     ExportMetadata("PrimaryFontColor", "#f1f5f9"),
     ExportMetadata("SecondaryFontColor", "#38bdf8")]
    public class AtlasPlugin : PluginBase
    {
        public override IXrmToolBoxPluginControl GetControl()
        {
            return new AtlasPluginControl();
        }
    }
}
