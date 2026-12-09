// Suggested audit reasons. A reason field with data-suggest="…" shows the suggestion as its placeholder when focused;
// pressing → (Right Arrow) while the field is empty fills it in. With text already typed, → moves the caret as usual.
// The value is set through the native setter and an input event, so Vue's v-model (and React state) see the change.
type Field = HTMLInputElement | HTMLTextAreaElement;
const isField = (el: EventTarget | null): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

export function installReasonSuggestions(doc: Document = document) {
  doc.addEventListener('focusin', event => {
    const el = event.target;
    if (!isField(el) || !el.dataset.suggest) return;
    el.placeholder = el.dataset.suggest + '  — press → to use';
    el.setAttribute('aria-keyshortcuts', 'ArrowRight');
  });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const el = event.target;
    if (!isField(el) || !el.dataset.suggest || el.value !== '' || el.readOnly || el.disabled) return;
    event.preventDefault();
    const text = el.dataset.suggest.slice(0, el.maxLength > 0 ? el.maxLength : undefined);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.setSelectionRange(text.length, text.length);
  });
}
