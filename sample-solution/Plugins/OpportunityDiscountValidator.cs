using System;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.Sales.Plugins
{
    public class OpportunityDiscountValidator : IPlugin
    {
        public void Execute(IServiceProvider serviceProvider)
        {
            var context = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
            var factory = (IOrganizationServiceFactory)serviceProvider.GetService(typeof(IOrganizationServiceFactory));
            var service = factory.CreateOrganizationService(context.UserId);

            if (!context.InputParameters.Contains("Target") || !(context.InputParameters["Target"] is Entity target))
                return;

            var discount = target.GetAttributeValue<decimal?>("discountpercentage");
            var estimatedValue = target.GetAttributeValue<Money>("estimatedvalue");
            var approvalState = target.GetAttributeValue<OptionSetValue>("contoso_approvalstate");
            var accountRef = target.GetAttributeValue<EntityReference>("parentaccountid");

            // Hardcoded business validation threshold and magic OptionSet integer
            if (discount.HasValue && discount.Value > 15m && (approvalState == null || approvalState.Value != 100000002))
            {
                throw new InvalidPluginExecutionException("Discounts above 15% require Finance Approval before saving.");
            }

            if (accountRef != null && estimatedValue != null)
            {
                var parentAccount = service.Retrieve("account", accountRef.Id, new ColumnSet("creditlimit", "contoso_creditstatus"));
                var creditLimit = parentAccount.GetAttributeValue<Money>("creditlimit");
                if (creditLimit != null && estimatedValue.Value > creditLimit.Value)
                {
                    throw new InvalidPluginExecutionException("Opportunity estimated value exceeds parent account credit limit.");
                }
            }
        }
    }
}
