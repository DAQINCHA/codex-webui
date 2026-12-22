// Codex can wait for several answers in a single Plan request.
export function questionForm(questions, submit, showError) {
  const form = document.createElement('form');
  form.className = 'approval-card plan-questions';
  const fields = questions.map(question => {
    const field = document.createElement('fieldset');
    const title = document.createElement('legend');
    title.textContent = question.question;
    field.append(title);
    const input = document.createElement('input');
    input.type = question.isSecret ? 'password' : 'text';
    input.autocomplete = 'off';
    input.placeholder = '输入回答';
    input.required = true;
    for (const option of question.options || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = [option.label, option.description].filter(Boolean).join(' · ');
      button.onclick = () => { input.value = option.label };
      field.append(button);
    }
    field.append(input);
    form.append(field);
    return [question.id, input];
  });
  const send = document.createElement('button');
  send.type = 'submit';
  send.textContent = '提交回答';
  form.append(send);
  form.onsubmit = async event => {
    event.preventDefault();
    send.disabled = true;
    try {
      const answers = Object.fromEntries(fields.map(([id, input]) => [id, {answers:[input.value]}]));
      await submit({answers});
    } catch (error) {
      send.disabled = false;
      showError(error.message);
    }
  };
  return form;
}
