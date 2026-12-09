/* Self sign-up: username, password, ID number and an ID photo. The request
 * waits for HR approval (admin → Account requests). */
import { requestAccount } from "../services/auth.js";
import { toast, installGlobalHandlers } from "../core/toast.js";
import { qs } from "../core/dom.js";

installGlobalHandlers();

// Firestore documents max out at 1 MB, so the photo is shrunk to a JPEG
// well under that before it is sent.
const MAX_CHARS = 700000;
async function shrinkPhoto(file) {
  const img = await createImageBitmap(file);
  let side = 1400;
  for (let q = 0.8; ; q -= 0.1) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; // JPEG has no transparency; keep see-through PNG corners white
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", q);
    if (url.length <= MAX_CHARS) return url;
    if (q < 0.45) { side = Math.round(side * 0.75); q = 0.9; }
    if (side < 300) throw new Error("That photo is too large. Try another one.");
  }
}

let photo = "";
qs("#su-photo").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    if (!file.type.startsWith("image/")) throw new Error("Choose a photo (JPG or PNG).");
    photo = await shrinkPhoto(file);
    const prev = qs("#su-preview");
    prev.src = photo;
    prev.hidden = false;
    qs("#su-photo-label").textContent = "Change photo";
  } catch (err) {
    photo = "";
    toast(err.message || "Could not read that photo", "error");
  }
});

qs("#su-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = qs("#su-btn");
  const errBox = qs("#su-error");
  errBox.style.display = "none";
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span> Sending…`;
  try {
    const r = await requestAccount({
      name: qs("#su-name").value, username: qs("#su-user").value,
      password: qs("#su-pass").value, confirm: qs("#su-pass2").value,
      idNumber: qs("#su-id").value, sex: qs("#su-sex").value, phone: qs("#su-phone").value.trim(),
      idPhoto: photo,
    });
    qs(".login-wrap .card").innerHTML = `<h3 style="margin-top:0">Request sent</h3>
      <p>HR will check your ID and approve the account. After that, sign in with the username <b class="ow">${r.username.replace(/[<>&"]/g, "")}</b> and your password.</p>
      <a class="btn btn-primary" href="login.html" style="width:100%">Back to sign in</a>`;
  } catch (err) {
    errBox.textContent = err.message || "Could not send the request";
    errBox.style.display = "block";
    errBox.scrollIntoView({ block: "center" });
    btn.disabled = false;
    btn.textContent = "Send for approval";
  }
});
