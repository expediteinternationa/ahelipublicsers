const form = document.getElementById("contact-form");
const submitButton = form.querySelector('button[type="submit"]');
const message = document.getElementById("contact-message");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submitButton.disabled = true;
  message.textContent = "";
  message.className = "contact-form-message";

  try {
    const response = await fetch("/api/contact-messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
    });
    const result = await response.json();
    if (!response.ok || !result.saved) {
      throw new Error(result.error || "Unable to send your message. Please try again.");
    }
    form.reset();
    message.textContent = "Thank you. Your message has been received.";
    message.classList.add("success");
  } catch (error) {
    message.textContent = error.message || "Unable to send your message. Please try again.";
    message.classList.add("error");
  } finally {
    submitButton.disabled = false;
  }
});
