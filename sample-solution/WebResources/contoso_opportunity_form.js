// Legacy Opportunity Main Form script
var Contoso = Contoso || {};
Contoso.OpportunityForm = (function () {
  var VIP_ACCOUNT_ID = "a1b2c3d4-5e6f-4789-abcd-ef0123456789";

  function onLoad(executionContext) {
    // Anti-pattern: deprecated Xrm.Page usage instead of executionContext.getFormContext()
    var discountAttr = Xrm.Page.getAttribute("discountpercentage");
    var approvalAttr = Xrm.Page.getAttribute("contoso_approvalstate");
    var parentAccount = Xrm.Page.getAttribute("parentaccountid");

    if (discountAttr && discountAttr.getValue() > 15 && approvalAttr) {
      Xrm.Page.ui.setFormNotification("Approval required for discounts over 15%.", "WARNING", "disc_warn");
    }

    if (parentAccount && parentAccount.getValue()) {
      var id = parentAccount.getValue()[0].id.replace(/[{}]/g, "");
      if (id.toLowerCase() === VIP_ACCOUNT_ID) {
        Xrm.WebApi.retrieveRecord("account", id, "?$select=creditlimit,contoso_creditstatus");
      }
    }
  }

  return { onLoad: onLoad };
})();
