// SPDX-License-Identifier: MPL-2.0
// Visibility is independent of the tools that own points and results.
export function createViewerLayout(workspace: HTMLElement, menu: HTMLDetailsElement,
  cancelMeasurement: () => void, cancelPlacement: () => void) {
  const panels = workspace.querySelectorAll<HTMLElement>('.side-panel');
  const toggles = workspace.querySelectorAll<HTMLButtonElement>('button[aria-controls$="-panel"]');
  const summary = menu.querySelector('summary')!;
  const exitMeasurement = document.getElementById('measure-exit')!;
  const compact = workspace.querySelectorAll<HTMLButtonElement>('.compact-toggle');
  const modes = workspace.querySelectorAll<HTMLButtonElement>('#measure-actions button');
  const context = document.getElementById('object-tools')!;

  function closeMenus() {
    menu.open = false;
    compact.forEach(button => button.ariaExpanded = 'false');
  }

  function showPanel(panel: HTMLElement | null) {
    panels.forEach(item => item.hidden = item !== panel);
    toggles.forEach(button => button.ariaExpanded = String(button.getAttribute('aria-controls') === panel?.id));
  }

  toggles.forEach(button => {
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    const fromMenu = menu.contains(button);
    const close = panel.querySelector<HTMLButtonElement>('.panel-heading button')!;
    button.addEventListener('click', () => {
      closeMenus();
      showPanel(panel.hidden ? panel : null);
      if (fromMenu && !panel.hidden) {
        panel.querySelector('.app-info-content')!.scrollTop = 0;
        close.focus();
      }
    });
    close.addEventListener('click', () => {
      showPanel(null);
      const trigger = fromMenu ? summary : button;
      (trigger.getClientRects().length ? trigger : document.getElementById('view-toggle')!).focus();
    });
  });

  // Capture before the measurement and section tools handle Escape on window.
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape') return;
    if (!menu.open && !workspace.querySelector('.app-info:not([hidden])')) return;
    event.preventDefault();
    closeMenus();
    showPanel(null);
    summary.focus();
  }, true);
  workspace.addEventListener('pointerdown', event => {
    // On small screens closing the menu moves Avsluta. Let its click finish first.
    if (menu.open && event.target !== exitMeasurement && !menu.contains(event.target as Node)) menu.open = false;
  }, true);

  compact.forEach(button => button.addEventListener('click', () => {
    const opening = button.ariaExpanded !== 'true';
    closeMenus();
    showPanel(null);
    button.ariaExpanded = String(opening);
  }));
  menu.addEventListener('toggle', () => {
    if (menu.open) {
      compact.forEach(button => button.ariaExpanded = 'false');
      showPanel(null);
    }
  });
  const viewToggle = workspace.querySelector<HTMLButtonElement>('#view-toggle')!;
  workspace.querySelectorAll<HTMLButtonElement>('#view-actions button').forEach(button => {
    button.addEventListener('click', () => {
      if (!button.disabled && viewToggle.ariaExpanded === 'true') viewToggle.ariaExpanded = 'false';
    });
  });
  workspace.querySelector('canvas')!.addEventListener('pointerdown', closeMenus);
  window.addEventListener('resize', closeMenus);

  function selectMeasurement(mode: HTMLButtonElement | null) {
    modes.forEach(button => button.ariaPressed = String(button === mode));
    cancelMeasurement();
  }
  exitMeasurement.addEventListener('click', () => {
    closeMenus();
    selectMeasurement(null);
  });
  modes.forEach(button => button.addEventListener('click', () => {
    const selected = button.ariaPressed === 'true';
    closeMenus();
    showPanel(null);
    cancelPlacement();
    selectMeasurement(selected ? null : button);
  }));
  // Only starting a placement takes the point picker from a measurement.
  for (const id of ['section-place', 'section-vertical']) {
    const button = document.getElementById(id)!;
    button.addEventListener('click', () => {
      if (button.ariaPressed === 'true') selectMeasurement(null);
    });
  }

  return {
    reset() {
      closeMenus();
      showPanel(null);
      selectMeasurement(null);
    },
    selection(selected: boolean) {
      context.hidden = !selected;
      if (!selected && !document.getElementById('property-panel')!.hidden) showPanel(null);
    },
  };
}
