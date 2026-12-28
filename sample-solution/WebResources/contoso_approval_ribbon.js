// Modern Approval Request Ribbon / Form script
var Contoso = Contoso || {};
Contoso.ApprovalRibbon = (function () {
  function onDecisionChange(executionContext) {
    var formContext = executionContext.getFormContext();
    var decisionAttr = formContext.getAttribute("contoso_decision");
    var commentCtrl = formContext.getControl("contoso_approvercomment");

    if (!decisionAttr || !commentCtrl) return;
    var hasDecision = decisionAttr.getValue() !== null;
    formContext.getAttribute("contoso_approvercomment").setRequiredLevel(hasDecision ? "required" : "none");
  }

  return { onDecisionChange: onDecisionChange };
})();
