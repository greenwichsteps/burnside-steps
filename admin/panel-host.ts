/**
 * What differs between the hosts that share this module. Flags can't express
 * it: a host's extra surface can be whole screens carrying their own flows,
 * its own nav, and a structurally different snippet builder. None of that is
 * expressible as a boolean.
 *
 * So each host injects its own tabs, nav markup, and snippet builder instead
 * of the shared module branching on flags. Projects, Integrations and
 * Screenshots are the screens every host gets; everything else is a tab the
 * host supplies.
 *
 * A host omitting a tab is a stronger guarantee than a flag, because there is
 * no boolean left to flip. It is still only a UI fact, though, and not an
 * access control: a screen nobody can navigate to is not a screen nobody can
 * reach. Anything that must actually be denied is enforced by the host's own
 * server routes, and a tab's absence here is never the thing enforcing it.
 */
export interface PanelTab {
  /** The sidebar item's id, e.g. "nav-a". Also what the shell's `active` names for this screen. */
  id: string;
  /** The sidebar item's label, e.g. "Account". */
  label: string;
  /** The screen's name in the URL's hash, e.g. "account", so a refresh lands back on it. */
  path: string;
  /** Renders this tab's screen into the shell. */
  render: (host: PanelHost) => void | Promise<void>;
}

export interface PanelHost {
  /** API prefix: "/admin/api" on a self-hosted relay. */
  apiBase: string;
  /** A host with accounts: the signed-in account, whose email the sidebar shows above Sign out. */
  account?: { email: string };
  /** Sign-out differs per host, so the host supplies it. */
  signOut: () => void;
  /** Screens beyond Projects, Integrations and Screenshots, which every host shares. */
  tabs: PanelTab[];
  /**
   * Host-specific HTML for the sidebar's plan box, after the usage line and before the account
   * block.
   */
  navExtra?: () => string;
  /** Wires up whatever navExtra() rendered. */
  wireNavExtra?: () => void;
  /**
   * Completes "..., or {upgradeHint} to remove the limit." in the project-cap note. The host
   * says how its own operator upgrades, so shared copy never names a host's screen.
   * A trusted host constant, interpolated as HTML: never build it from user input. A button in it
   * carrying a nav item's id in `data-nav` goes to that screen.
   * Optional: self-hosting has nothing to upgrade to, so it supplies none and every note
   * that would end "or {upgradeHint}" drops that clause.
   */
  upgradeHint?: string;
  /**
   * What a host with plans calls them, for the sentences that explain a limit: `limited` is the
   * plan the limit comes from ("the free plan"), `full` the plan without it ("Pro"). Plain text.
   * A self-hosted relay has no limits, so those sentences never render there and it supplies none;
   * a host with limits that names no plans gets neutral wording instead.
   */
  plans?: { limited: string; full: string };
  /**
   * The sidebar plan box's line, for a host with plans: given how many projects there are and the
   * plan's cap, what to say about them. A self-hosted relay has no plan to name, so it supplies
   * none and the shell shows no line at all.
   */
  usageLine?: (u: { used: number; max: number }) => string;
  /**
   * For a host whose relay allows no GitLab server but gitlab.com: the panel then offers no other,
   * so no Host field and no instructions for a server of your own. A self-hosted relay leaves it
   * unset.
   */
  gitlabComOnly?: boolean;
  /**
   * What the Screenshots screen must say about this host's storage, as HTML, shown under its
   * title: for a host that limits how long screenshots are kept or when they are stored. A
   * self-hosted relay keeps everything it stores, so it supplies none.
   */
  screenshotsNotice?: () => string;
  /** Builds the embed snippet for a project. The origin is closed over by the host. */
  buildSnippet: (projectId: string, mode?: string, consent?: boolean) => string;
}
