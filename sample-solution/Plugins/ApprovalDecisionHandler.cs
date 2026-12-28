using System;
using Microsoft.Xrm.Sdk;

namespace Contoso.Sales.Plugins
{
    public class ApprovalDecisionHandler : IPlugin
    {
        public void Execute(IServiceProvider serviceProvider)
        {
            var context = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
            var factory = (IOrganizationServiceFactory)serviceProvider.GetService(typeof(IOrganizationServiceFactory));
            var service = factory.CreateOrganizationService(context.UserId);

            if (!context.InputParameters.Contains("Target") || !(context.InputParameters["Target"] is Entity target))
                return;

            var opportunityRef = target.GetAttributeValue<EntityReference>("contoso_opportunityid");
            var decision = target.GetAttributeValue<OptionSetValue>("contoso_decision");
            if (opportunityRef == null || decision == null)
                return;

            var oppUpdate = new Entity("opportunity", opportunityRef.Id);
            oppUpdate["contoso_approvalstate"] = decision;
            service.Update(oppUpdate);
        }
    }
}
