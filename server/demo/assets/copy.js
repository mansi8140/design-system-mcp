// Copy buttons. data-copy names the element to copy; the nearest .copy-group holds the status text.
for (const button of document.querySelectorAll('[data-copy]')) {
  const source = document.getElementById(button.dataset.copy);
  const status = button.closest('.copy-group').querySelector('[role=status]');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source.value ?? source.textContent);
      status.textContent = 'Copied';
    } catch {
      if (source.select) {
        source.focus();
        source.select();
      } else {
        getSelection().selectAllChildren(source);
      }
      status.textContent = 'Copying was blocked. The text is selected, so you can copy it yourself.';
    }
  });
}
