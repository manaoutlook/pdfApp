// ============================================================
// SmartPDF - Activation window renderer
// ------------------------------------------------------------
// Talks to the main process over IPC only. Whether this window is
// a blocking "gate" (app locked) or a normal dialog is passed in
// the URL query by main/licensing/activation-window.js.
// ============================================================

const { ipcRenderer } = require('electron');

const isGate = new URLSearchParams(location.search).get('gate') === '1';

const els = {
  statusPill: document.getElementById('statusPill'),
  statusTitle: document.getElementById('statusTitle'),
  statusSub: document.getElementById('statusSub'),
  checkedAt: document.getElementById('checkedAt'),
  licenseDetails: document.getElementById('licenseDetails'),
  warningBox: document.getElementById('warningBox'),
  keyInput: document.getElementById('keyInput'),
  activateBtn: document.getElementById('activateBtn'),
  deactivateBtn: document.getElementById('deactivateBtn'),
  message: document.getElementById('message'),
  machineId: document.getElementById('machineId'),
  copyBtn: document.getElementById('copyBtn'),
  continueBtn: document.getElementById('continueBtn'),
  closeBtn: document.getElementById('closeBtn'),
  versionLabel: document.getElementById('versionLabel'),
};

function formatDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch (err) {
    return iso;
  }
}

function setPill(text, variant) {
  els.statusPill.textContent = text;
  els.statusPill.className = 'lic-pill' + (variant ? ' is-' + variant : '');
}

function setMessage(text, variant) {
  if (!text) {
    els.message.hidden = true;
    els.message.textContent = '';
    return;
  }
  els.message.hidden = false;
  els.message.textContent = text;
  els.message.className = 'lic-message is-' + (variant || 'info');
}

function renderDetails(status) {
  const lic = status.license;
  if (!lic) {
    els.licenseDetails.hidden = true;
    return;
  }
  const rows = [
    ['Customer', lic.customer || '—'],
    ['Licence id', lic.licenseId || '—'],
    ['Edition', lic.edition || '—'],
    ['Valid until', lic.perpetual ? 'Perpetual' : formatDate(lic.expiresAt)],
    ['Machine', lic.machineBound ? 'Bound to this computer' : 'Any computer'],
  ];
  els.licenseDetails.innerHTML = rows
    .map(([k, v]) => '<span>' + k + '</span><span>' + String(v) + '</span>')
    .join('');
  els.licenseDetails.hidden = false;
}

function render(status) {
  els.checkedAt.textContent = status.checkedAt ? 'Checked ' + formatDate(status.checkedAt) : '';
  els.versionLabel.textContent = status.appVersion ? 'SmartPDF v' + status.appVersion : '';
  els.machineId.textContent = status.machineId || 'unavailable';

  let warning = '';
  let title = '';
  let sub = '';

  switch (status.status) {
    case 'licensed': {
      const lic = status.license || {};
      setPill('Licensed', 'licensed');
      title = 'This copy is licensed';
      if (lic.perpetual) {
        sub = 'Perpetual licence' + (lic.customer ? ' for ' + lic.customer : '') + '.';
      } else {
        const days = lic.daysLeft;
        sub = 'Valid until ' + formatDate(lic.expiresAt) +
          (days !== null && days !== undefined
            ? ' (' + days + ' day' + (days === 1 ? '' : 's') + ' left)'
            : '') + '.';
      }
      break;
    }
    case 'trial': {
      const t = status.trial;
      setPill('Trial', 'trial');
      title = t.daysLeft + ' day' + (t.daysLeft === 1 ? '' : 's') + ' left in your trial';
      sub = 'Trial started ' + formatDate(t.startedAt) + ' and ends ' + formatDate(t.expiresAt) +
        '. Enter a licence key at any time to keep using SmartPDF.';
      break;
    }
    case 'trial-expired': {
      setPill('Trial ended', 'expired');
      title = 'Your ' + status.trial.days + '-day trial has ended';
      sub = 'Enter a licence key below to continue using SmartPDF. Your documents and settings are untouched.';
      break;
    }
    case 'tampered': {
      setPill('Activation required', 'expired');
      title = 'A valid licence is required on this computer';
      sub = 'The trial record on this machine was modified or removed. Please activate SmartPDF with a licence key.';
      warning = 'SmartPDF detected that its trial information was altered on this computer, ' +
        'so the remaining trial days can no longer be trusted. If you believe this is a mistake, ' +
        'contact support with this machine id.';
      break;
    }
    case 'clock-tampered': {
      setPill('Activation required', 'expired');
      title = 'The system clock was moved backwards';
      sub = 'SmartPDF relies on the system clock. Please correct the date and time, then restart the app.';
      warning = 'A backwards clock change was detected on this computer, which would otherwise ' +
        'extend the trial or the licence. Set the correct date/time and restart SmartPDF.';
      break;
    }
    default: {
      setPill('Unavailable', 'expired');
      title = 'Licence status unavailable';
      sub = status.error || 'The licensing module could not be initialised.';
    }
  }

  els.statusTitle.textContent = title;
  els.statusSub.textContent = sub;
  renderDetails(status);

  els.warningBox.hidden = !warning;
  if (warning) els.warningBox.textContent = warning;

  if (status.licenseProblem) {
    setMessage('Stored licence key problem: ' + status.licenseProblem + '. Please activate again.', 'error');
  }

  els.deactivateBtn.hidden = !status.license;
  // "Continue" only makes sense when the app is allowed to run and this
  // window was opened as a normal dialog (gate mode has nothing behind it).
  els.continueBtn.hidden = !status.allowed || isGate;
  els.closeBtn.hidden = isGate;
  els.continueBtn.textContent = status.status === 'licensed' ? 'Continue' : 'Continue trial';
}

async function refresh() {
  try {
    const status = await ipcRenderer.invoke('license:get-status');
    render(status);
  } catch (err) {
    setMessage('Could not read licence status: ' + err.message, 'error');
  }
}

async function activate() {
  const key = els.keyInput.value.trim();
  if (!key) {
    setMessage('Please paste your licence key first.', 'error');
    els.keyInput.focus();
    return;
  }

  els.activateBtn.disabled = true;
  els.activateBtn.textContent = 'Activating…';
  setMessage('');

  try {
    const result = await ipcRenderer.invoke('license:activate', key);
    if (!result || !result.ok) {
      setMessage((result && result.message) || 'Activation failed.', 'error');
      return;
    }

    render(result.status);
    els.keyInput.value = '';
    setMessage('Licence activated. Thank you!', 'success');

    setTimeout(() => {
      ipcRenderer.send('license:continue');
    }, 900);
  } catch (err) {
    setMessage('Activation failed: ' + err.message, 'error');
  } finally {
    els.activateBtn.disabled = false;
    els.activateBtn.textContent = 'Activate';
  }
}

els.activateBtn.addEventListener('click', activate);

els.keyInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) activate();
});

els.copyBtn.addEventListener('click', async () => {
  const id = els.machineId.textContent;
  if (!id || id === '—') return;
  try {
    await navigator.clipboard.writeText(id);
    els.copyBtn.textContent = 'Copied';
    setTimeout(() => { els.copyBtn.textContent = 'Copy'; }, 1500);
  } catch (err) {
    setMessage('Could not copy — select the id manually.', 'error');
  }
});

els.deactivateBtn.addEventListener('click', async () => {
  const result = await ipcRenderer.invoke('license:deactivate');
  if (result && result.ok) {
    setMessage('Licence removed from this computer.', 'info');
    els.keyInput.value = '';
    render(result.status);
  }
});

els.continueBtn.addEventListener('click', () => ipcRenderer.send('license:continue'));
els.closeBtn.addEventListener('click', () => ipcRenderer.send('license:close'));

ipcRenderer.on('license:status-changed', (event, status) => render(status));

refresh();
