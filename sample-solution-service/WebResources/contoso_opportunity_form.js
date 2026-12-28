// Companion solution also packages a modified copy of contoso_opportunity_form.js (creates active-layer collision!)
var Contoso = Contoso || {};
Contoso.ServiceAccountExtension = (function () {
  function onLoad(executionContext) {
    var formContext = executionContext.getFormContext();
    var sla = formContext.getAttribute("contoso_slatier");
    if (sla) sla.getValue();
  }
  return { onLoad: onLoad };
})();
