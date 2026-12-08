# Chrome workflow evidence

8 December 2026, isolated Dashmint on local commit 405a395, real MySQL 8.4.7. The browser used synthetic records and test identities. Screenshots are viewport-only exports. Device emulation used 390 × 869 and 720 × 869 CSS px with a 2× capture scale. Desktop checks used the normal maximized Chrome viewport.

| ID | Browser workflow | Observed |
| --- | --- | --- |
| BR-01 | Sign in as super admin, locate Audit analytics workspace in Main Control Hub, open the generated dashboard. | First page rendered a $300.11 total and seven orders. It exposed the three generated pages and the saved Accuracy checks page. |
| BR-02 | Click the largest, PAID donut segment, then reload the browser. | The chart selection appeared as a PAID chip, the KPI changed to $250.04 and the recent-orders table showed PAID rows. Reload returned to $300.11 and cleared the filter. See DM-14. |
| BR-03 | Open Accuracy checks, enter Edit Dashboard, edit the sales donut to a bar, rename it Audit saved bar and save. Reload and reselect Accuracy checks. | The horizontal bar and new title persisted. The active page reverted to the default on reload. The individual edit toolbars crowd adjacent cards at the desktop width. |
| BR-04 | Use the status dropdown to select UNMAPPED_STATUS. The only matching amount is NULL. | The card displayed **$0**, alongside a chart with the category but no amount. An independent post-browser API probe returned JSON null for the same filter. See DM-09. |
| BR-05 | Verify valid and invalid widgets together, then switch to a 390 px emulated viewport. | A bad widget showed the missing-table error and left the valid widget renderable. At 390 px the tab strip scrolled horizontally, hiding the already active tab until scrolled, and controls took up most of the first viewport. |
| BR-06 | Sign out and sign in as the view-only report recipient. Open Audit paid sales from Assigned reports. | Only the assigned report appeared. The standalone report showed **250.04** on one row and no Export CSV action or dataset navigation. The summary viewer did not display the static PAID criterion next to the result. |
| BR-07 | View the recipient’s report at 720 px. | The summary table, search, return link and pagination remained visible. Keyboard traversal, assistive-technology announcements, automatic screenshot comparison and wider tables remain separate tests. |
| BR-08 | As super admin, open a saved dashboard with four widgets on a 1M-row table. Refresh, then filter to PAID at 720 px with Chrome DevTools. | Refreshed total $4,859,117.91 and filtered total $3,887,287.52 matched direct SQL. The browser measured 839 ms and 2.86 s for the respective batch requests. See [performance and limits](PERFORMANCE.md). |

### 390 px dashboard and filter controls

![Dashboard in the 390 px Chrome viewport](qa/browser-mobile-dashboard.png)

### 720 px report-only viewer

![Standalone assigned report showing 250.04](qa/browser-report-recipient.png)

The role handoff used the saved report and normal permissions. The audit did not simulate browser network throttling or record a production Performance trace. The [performance report](PERFORMANCE.md) covers measured API, SQL-plan and process evidence separately.
