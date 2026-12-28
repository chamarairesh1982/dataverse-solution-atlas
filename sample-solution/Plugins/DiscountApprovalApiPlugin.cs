using System;
using Microsoft.Xrm.Sdk;

namespace Contoso.Sales.Plugins
{
    public class DiscountApprovalApiPlugin : IPlugin
    {
        public void Execute(IServiceProvider serviceProvider)
        {
            var context = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
            var factory = (IOrganizationServiceFactory)serviceProvider.GetService(typeof(IOrganizationServiceFactory));
            var service = factory.CreateOrganizationService(context.UserId);

            if (!context.InputParameters.Contains("Target") || !(context.InputParameters["Target"] is EntityReference target))
                return;

            var oppUpdate = new Entity("opportunity", target.Id);
            oppUpdate["contoso_approvalstate"] = new OptionSetValue(1);
            service.Update(oppUpdate);
            context.OutputParameters["Approved"] = true;
        }
    }
}
