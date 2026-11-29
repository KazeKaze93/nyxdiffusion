// Host side of NyxxWorks in the A1111 family: one button that opens the page in a tab of its
// own. NyxxWorks is a whole interface, not a tool over the host page, so it is not shown
// over it.
// Host JS: no arrow functions, no template literals.
(function () {
    var PAGE = '/nyxxworks/ui';
    var ID = 'nyxxworks_open';

    function app() {
        return (typeof gradioApp === 'function') ? gradioApp() : document;
    }

    function place() {
        if (app().querySelector('#' + ID)) {
            return;
        }
        // The row of quick settings at the top of the page: it is on every tab.
        var row = app().querySelector('#quicksettings');
        if (!row) {
            return;
        }
        var button = document.createElement('button');
        button.id = ID;
        button.type = 'button';
        button.textContent = 'NyxxWorks';
        button.title = 'Open NyxxWorks in a tab of its own';
        button.className = 'lg secondary gradio-button';
        button.style.cssText = 'align-self:flex-end;flex:0 0 auto;min-width:0;margin-left:auto;';
        button.addEventListener('click', function () {
            // One named tab: pressing again goes back to it instead of opening another.
            window.open(PAGE, 'nyxxworks');
        });
        row.appendChild(button);
    }

    if (typeof onUiLoaded === 'function') {
        onUiLoaded(place);
    } else {
        document.addEventListener('DOMContentLoaded', place);
    }
})();
