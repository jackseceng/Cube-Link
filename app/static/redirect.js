// Counts down from FORWARD_DELAY_SECONDS, then forwards to the "Go now" link.
// The meta refresh tag in redirect.html is the fallback if this script does not run.
const FORWARD_DELAY_SECONDS = 5;
const goLink = document.getElementById("golink");
const timerValue = document.getElementById("forwardtimer");
if (goLink && timerValue) {
  let remaining = FORWARD_DELAY_SECONDS;
  timerValue.textContent = remaining;
  const timerId = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(timerId);
      window.location.assign(goLink.getAttribute("href"));
      return;
    }
    timerValue.textContent = remaining;
  }, 1000);
}
