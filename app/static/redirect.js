// Countdown and cancel handling for the destination preview page.
// The destination URL is only ever taken from the "Go to link" button href so
// no full URL is duplicated anywhere else in the DOM.
const FORWARD_DELAY_SECONDS = 5;

const goLink = document.getElementById("golink");
const cancelButton = document.getElementById("cancelforward");
const statusLine = document.getElementById("forwardstatus");
const loader = document.getElementById("forwardloader");

function updateStatus(remaining) {
  statusLine.textContent = `Forwarding in ${remaining} seconds…`;
}

function forwardNow() {
  window.location.assign(goLink.getAttribute("href"));
}

if (goLink && cancelButton && statusLine) {
  let remaining = FORWARD_DELAY_SECONDS;
  updateStatus(remaining);

  const timerId = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(timerId);
      forwardNow();
      return;
    }
    updateStatus(remaining);
  }, 1000);

  cancelButton.addEventListener("click", () => {
    clearInterval(timerId);
    cancelButton.setAttribute("hidden", "");
    if (loader) {
      loader.setAttribute("hidden", "");
    }
    statusLine.textContent = "Redirect cancelled — nothing was forwarded.";
  });
}
