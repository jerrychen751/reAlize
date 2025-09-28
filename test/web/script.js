document.addEventListener("DOMContentLoaded", () => {
  const primary = document.getElementById("primary-action");
  const secondary = document.getElementById("secondary-action");
  const neutral = document.getElementById("neutral-action");

  [primary, secondary, neutral].forEach((btn) => {
    btn.addEventListener("click", () => {
      console.log(`Clicked: ${btn.id}`);
    });
  });
});

