import assert from 'node:assert/strict';
import test from 'node:test';
import {
  currentParentRoute,
  handleBackNavigation,
  initialNavigation,
  popParentRoute,
  pushParentRoute,
  resetAuthenticatedNavigation,
  selectGuardTab,
  selectParentTab,
  setAuthScreen,
  setGuardScreen,
} from '../src/navigation.ts';

test('unauthenticated stack toggles welcome/activate and handles back press', () => {
  let nav = initialNavigation();
  assert.equal(nav.authScreen, 'welcome');
  assert.equal(handleBackNavigation(nav, null).handled, false);

  nav = setAuthScreen(nav, 'activate');
  assert.equal(nav.authScreen, 'activate');
  const back = handleBackNavigation(nav, null);
  assert.equal(back.handled, true);
  assert.equal(back.next.authScreen, 'welcome');
});

test('parent stack navigates students -> detail -> caregiver/authorization/qr and pops cleanly', () => {
  let nav = initialNavigation();
  assert.deepEqual(currentParentRoute(nav), { name: 'students' });

  nav = pushParentRoute(nav, { name: 'student-detail', studentId: 's1' });
  nav = pushParentRoute(nav, { name: 'caregiver-form', studentId: 's1', mode: 'create' });
  assert.deepEqual(currentParentRoute(nav), { name: 'caregiver-form', studentId: 's1', mode: 'create' });

  // Hardware back pops nested screen first.
  const back1 = handleBackNavigation(nav, 'PADRE');
  assert.equal(back1.handled, true);
  assert.deepEqual(currentParentRoute(back1.next), { name: 'student-detail', studentId: 's1' });

  // Re-tapping Familia tab from nested screen pops back to root students list.
  const toRoot = selectParentTab(nav, 'family');
  assert.deepEqual(currentParentRoute(toRoot), { name: 'students' });

  // Switching to History tab and pressing back returns to Familia tab.
  const onHistory = selectParentTab(toRoot, 'history');
  assert.equal(onHistory.parentTab, 'history');
  const backFromTab = handleBackNavigation(onHistory, 'PADRE');
  assert.equal(backFromTab.handled, true);
  assert.equal(backFromTab.next.parentTab, 'family');

  // At root of Familia tab, back is not intercepted (lets OS exit).
  assert.equal(handleBackNavigation(backFromTab.next, 'PADRE').handled, false);
  assert.deepEqual(popParentRoute(backFromTab.next).parentStack, [{ name: 'students' }]);
});

test('guard navigation protects active door operations against accidental hardware back', () => {
  let nav = initialNavigation();
  nav = setGuardScreen(nav, 'scanner');
  assert.equal(handleBackNavigation(nav, 'GUARDIA').next.guardScreen, 'home');

  nav = setGuardScreen(nav, 'verify');
  assert.equal(handleBackNavigation(nav, 'GUARDIA').next.guardScreen, 'home');

  nav = setGuardScreen(nav, 'operation');
  const blocked = handleBackNavigation(nav, 'GUARDIA', { hasActiveOperation: true });
  assert.equal(blocked.handled, true);
  assert.equal(blocked.next.guardScreen, 'operation');

  const closed = handleBackNavigation(nav, 'GUARDIA', { hasActiveOperation: false });
  assert.equal(closed.handled, true);
  assert.equal(closed.next.guardScreen, 'home');

  const onAccount = selectGuardTab(nav, 'account');
  const backToGate = handleBackNavigation(onAccount, 'GUARDIA', { hasActiveOperation: true });
  assert.equal(backToGate.handled, true);
  assert.equal(backToGate.next.guardTab, 'gate');
});

test('logout or background eviction resets all authenticated routes to safe roots', () => {
  let nav = initialNavigation();
  nav = pushParentRoute(nav, { name: 'student-detail', studentId: 's1' });
  nav = pushParentRoute(nav, { name: 'qr', studentId: 's1', authorizationId: 'a1' });
  nav = selectParentTab(nav, 'history');
  nav = setGuardScreen(nav, 'verify');
  nav = selectGuardTab(nav, 'account');

  const reset = resetAuthenticatedNavigation(nav);
  assert.equal(reset.parentTab, 'family');
  assert.deepEqual(reset.parentStack, [{ name: 'students' }]);
  assert.equal(reset.guardTab, 'gate');
  assert.equal(reset.guardScreen, 'home');
});
