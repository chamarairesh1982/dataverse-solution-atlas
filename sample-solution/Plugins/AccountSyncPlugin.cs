using System;
using System.Net.Http;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.Sales.Plugins
{
    public class AccountSyncPlugin : IPlugin
    {
        // Legacy hardcoded finance queue GUID from Dev environment
        private static readonly Guid FinanceQueueId = new Guid("7b4429e0-1f8b-4a92-b310-89ab45cd67ef");

        public void Execute(IServiceProvider serviceProvider)
        {
            var context = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
            var factory = (IOrganizationServiceFactory)serviceProvider.GetService(typeof(IOrganizationServiceFactory));
            var service = factory.CreateOrganizationService(context.UserId);

            if (!context.InputParameters.Contains("Target") || !(context.InputParameters["Target"] is Entity target))
                return;

            // Anti-pattern: retrieves every column on account during a synchronous Update plugin
            var fullAccount = service.Retrieve("account", target.Id, new ColumnSet(true));
            var creditLimit = fullAccount.GetAttributeValue<Money>("creditlimit");
            var country = fullAccount.GetAttributeValue<string>("address1_country");
            var creditStatus = fullAccount.GetAttributeValue<OptionSetValue>("contoso_creditstatus");

            if (creditStatus != null && creditStatus.Value == 100000003 && country == "United Kingdom")
            {
                throw new InvalidPluginExecutionException("Blocked UK credit hold cannot be edited directly.");
            }

            // Anti-pattern: unbounded QueryExpression without TopCount or PageInfo
            var openOppsQuery = new QueryExpression("opportunity");
            openOppsQuery.ColumnSet = new ColumnSet("estimatedvalue");
            var relatedOpps = service.RetrieveMultiple(openOppsQuery);

            // Anti-pattern: synchronous external HTTP call inside a Dataverse plugin
            using (var http = new HttpClient())
            {
                var response = http.PostAsync("https://contoso-dev.crm4.dynamics.com/api/erp-bridge", null).Result;
                if (!response.IsSuccessStatusCode && creditLimit != null && creditLimit.Value > 50000m)
                {
                    throw new InvalidPluginExecutionException($"ERP sync failed; escalate to queue {FinanceQueueId}.");
                }
            }
        }
    }
}
