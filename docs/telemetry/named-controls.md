# Sales X-Ray named controls

Use `data-sx-feature="<screen>_<area>_<control>"` on the element a person operates. Reuse a name for repeated instances of the same action, such as opening a chat row or choosing a filter, across responsive layouts. Keep names already used by dashboards. Feature names and transmitted value codes match `^[a-z][a-z0-9_]{0,47}$`.

## Attribute API

| Attribute         | Where to use it                                                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data-sx-feature` | On the button, link, input, form, dialog, sheet, menu or custom control. Shared Picker, Segmented, QueryTabs and Sheet accept the same prop.                                                                                                                                                     |
| `data-sx-value`   | On an enum choice. For a native select, put it on each eligible option. The select’s own attribute is the fallback. Picker exposes normalized keys for approved options. Set an option’s `telemetryValue` to `custom` for user-made choices. Picker also uses `custom` for unregistered options. |
| `sxKeys`          | Give Picker, CountTabs or ChipRow a list of code-owned keys. An unlisted key or a missing list produces `custom`. Picker’s built-in All row produces `all`. The managed Picker change uses the same code as its option.                                                                          |
| `telemetryValues` | Give Segmented or QueryTabs a literal list of permitted keys or a literal map from option keys to telemetry codes.                                                                                                                                                                               |
| `data-sx-kind`    | Use `change` or `toggle` for custom choices, `more` on a Show more control and `submit` on a named submit button. Use `managed` when the control reports its change directly from a shared keyboard and pointer handler.                                                                         |
| `data-sx-search`  | On a named search input. An optional numeric `data-sx-results` supplies the current query's result count once available.                                                                                                                                                                         |
| `data-sx-clears`  | On an explicit clear button. Set it to the search input's feature name so it can report the clear and cancel pending search telemetry.                                                                                                                                                           |
| `data-sx-overlay` | On a custom sheet or popup. Native dialogs and elements with dialog, alertdialog or menu roles are detected automatically when named.                                                                                                                                                            |

`sx.tap` continues to capture the role and viewport zone. `sx.feature_used` carries the control name and the event kind. Its other fields depend on the interaction.

| Kind               | When it fires                                                        | Fields                                                                                         |
| ------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `tap`              | A named click or keyboard activation                                 | Optional `value`                                                                               |
| `change`, `toggle` | Native selection changes, custom choices and switches                | Optional `value`. Basic checkboxes and switches use `on` or `off`.                             |
| `open`, `close`    | A named overlay becomes visible or closes                            | Optional `value`                                                                               |
| `submit`           | A named form submits or its named submit button invokes a submission | Optional `value`                                                                               |
| `swipe`            | An existing gesture commits a horizontal swipe                       | `value` is `left` or `right`. `action` describes the resulting action.                         |
| `refresh`          | An existing pull-to-refresh gesture commits                          | Control name for the page refresh                                                              |
| `more`             | A Show more control is activated                                     | Optional `value`                                                                               |
| `long_press`       | An existing hold handler commits                                     | Control name for the hold action                                                               |
| `searched`         | A nonempty search is idle for 1.5 seconds                            | `query_len` is `1-2`, `3-5` or `6+`. `results`, when supplied, is `0`, `1-5`, `6-20` or `21+`. |
| `search_cleared`   | A nonempty search is cleared                                         | No search fields                                                                               |

## Privacy and reporting

Use code constants from the `feature_value` enum in the analytics lake contract. Person and workspace IDs, lead names, phone numbers, form values, message bodies and query text stay outside this telemetry. Dynamic selections such as people and templates report the code `custom`. Search reports bucket labels. The browser checks known value codes against the taxonomy. Intake records unknown named-control values and kinds as `other` before writing the journal or hot store. A rejected batch is retried as halves, with individual retries for a rejected half.

The current consent, scrub, event admission and retention rules apply. Older clients can still send the original `feature` and `screen` payload. Hot rows store the optional enum as `payload.value`. The lake projects it as `feature_value` and preserves the existing numeric `value` for Web Vitals. Visible screen duration remains in `seen_ms` and scroll progress remains in `sx.scroll_depth`.

An unnamed interactive click emits `sx.feature_used` with `feature=unnamed`, `kind=tap`, the screen, target class and viewport zone. In the hot store, group these events by `payload.screen`, then by `payload.target` or `payload.zone` to locate gaps. Development builds warn using the element's tag and those same safe fields.

## Controls added

The screen headings describe where the control is defined. Shared controls report the active screen at runtime. The mobile bench owns the Leads, Calls library and X-Ray Report paths.

### Account

| Name                                     | Kind                             | Values                                                       |
| ---------------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| `account_closed_main_back_to_sales_x`    | `tap`                            | —                                                            |
| `account_closed_main_how_deletion_works` | `tap`                            | —                                                            |
| `account_closed_main_sales_x_ray`        | `tap`                            | —                                                            |
| `account_delete_cancel`                  | `tap`                            | —                                                            |
| `account_delete_check_again`             | `tap`                            | —                                                            |
| `account_delete_choose_a_new_owner`      | `tap`                            | —                                                            |
| `account_delete_delete_account`          | `tap`                            | —                                                            |
| `account_delete_delete_my_account`       | `submit`                         | —                                                            |
| `account_delete_how_deletion_works`      | `tap`                            | —                                                            |
| `account_delete_not_now`                 | `tap`                            | —                                                            |
| `account_delete_sign_out`                | `tap`                            | —                                                            |
| `account_delete_try_again`               | `tap`                            | —                                                            |
| `account_delete_typed`                   | `tap`                            | —                                                            |
| `account_main_sign_in`                   | `tap`                            | —                                                            |
| `account_navigation_my_ac_account`       | `tap`                            | —                                                            |
| `account_navigation_saved_calls`         | `tap`                            | —                                                            |
| `account_navigation_sign_out`            | `tap`                            | —                                                            |
| `account_profile_change`                 | `tap`                            | —                                                            |
| `account_profile_check_access_again`     | `tap`                            | —                                                            |
| `account_profile_country_or_region`      | `tap`, `change`, `open`, `close` | —                                                            |
| `account_profile_edit_details`           | `tap`                            | —                                                            |
| `account_profile_full_name`              | `tap`                            | —                                                            |
| `account_profile_phone_number_e164`      | `tap`                            | —                                                            |
| `account_profile_save_details_and_check` | `submit`                         | —                                                            |
| `account_profile_sign_in_again`          | `tap`                            | —                                                            |
| `account_profile_try_again`              | `tap`                            | —                                                            |
| `account_settings_analyse_a_call`        | `tap`                            | —                                                            |
| `account_settings_back_to_settings`      | `tap`                            | —                                                            |
| `account_settings_cancel`                | `tap`                            | —                                                            |
| `account_settings_cancel_renewal`        | `tap`                            | —                                                            |
| `account_settings_check_latest`          | `tap`                            | —                                                            |
| `account_settings_close_settings`        | `tap`                            | —                                                            |
| `account_settings_country_or_region`     | `tap`, `change`, `open`, `close` | —                                                            |
| `account_settings_edit_details`          | `tap`                            | —                                                            |
| `account_settings_email_support`         | `tap`                            | —                                                            |
| `account_settings_first_call_guide`      | `toggle`                         | `off`, `on`                                                  |
| `account_settings_invoice`               | `tap`                            | —                                                            |
| `account_settings_keep_renewal`          | `tap`                            | —                                                            |
| `account_settings_name`                  | `tap`                            | —                                                            |
| `account_settings_open`                  | `change`                         | `billing`, `general`, `help`, `profile`, `security`, `usage` |
| `account_settings_open_dashboard`        | `tap`                            | —                                                            |
| `account_settings_phone`                 | `tap`                            | —                                                            |
| `account_settings_plans_open`            | `tap`                            | —                                                            |
| `account_settings_receipt`               | `tap`                            | —                                                            |
| `account_settings_refresh_profile`       | `tap`                            | —                                                            |
| `account_settings_reload_activity`       | `tap`                            | —                                                            |
| `account_settings_report_a_problem`      | `tap`                            | —                                                            |
| `account_settings_save_details`          | `submit`                         | —                                                            |
| `account_settings_sign_out`              | `tap`                            | —                                                            |
| `account_settings_top_up_min`            | `tap`                            | —                                                            |
| `account_settings_top_up_minutes`        | `tap`                            | —                                                            |
| `account_settings_yes_stop_renewal`      | `tap`                            | —                                                            |

### App shell and navigation

| Name                                               | Kind                                | Values                                                             |
| -------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------ |
| `shell_add_call`                                   | `tap`                               | —                                                                  |
| `shell_add_import`                                 | `tap`                               | —                                                                  |
| `shell_add_lead`                                   | `tap`                               | —                                                                  |
| `shell_add_sheet`                                  | `tap`, `open`, `close`              | —                                                                  |
| `shell_add_task`                                   | `tap`                               | —                                                                  |
| `shell_ask_deepak_activate`                        | `tap`                               | —                                                                  |
| `shell_ask_deepak_another_lead`                    | `tap`                               | —                                                                  |
| `shell_ask_deepak_coaching_open`                   | `tap`                               | —                                                                  |
| `shell_ask_deepak_open_the_report`                 | `tap`                               | —                                                                  |
| `shell_ask_deepak_search`                          | `tap`, `searched`, `search_cleared` | —                                                                  |
| `shell_ask_deepak_sheet`                           | `tap`, `open`, `close`              | —                                                                  |
| `shell_banner_close_settings`                      | `tap`                               | —                                                                  |
| `shell_banner_hide_live_data_banner`               | `tap`                               | —                                                                  |
| `shell_banner_preference`                          | `toggle`                            | `off`, `on`                                                        |
| `shell_banner_sales_xray_open`                     | `tap`                               | —                                                                  |
| `shell_banner_settings`                            | `tap`                               | —                                                                  |
| `shell_banner_settings_dialog`                     | `open`, `close`                     | —                                                                  |
| `shell_brand_lockup_sales_x_ray_home`              | `tap`                               | —                                                                  |
| `shell_calm_add_lead`                              | `tap`                               | —                                                                  |
| `shell_calm_older_all`                             | `toggle`                            | `off`, `on`                                                        |
| `shell_calm_older_archive`                         | `tap`                               | —                                                                  |
| `shell_calm_older_back_to_leads`                   | `tap`                               | —                                                                  |
| `shell_calm_older_bring_choice`                    | `change`                            | `custom`                                                           |
| `shell_calm_older_bring_who_should_call_sheet`     | `tap`, `open`, `close`              | —                                                                  |
| `shell_calm_older_clear`                           | `tap`                               | —                                                                  |
| `shell_calm_older_clear_filters`                   | `tap`                               | —                                                                  |
| `shell_calm_older_days`                            | `toggle`                            | `off`, `on`                                                        |
| `shell_calm_older_days_before_a_lead`              | `change`                            | `days_14`, `days_30`, `days_60`, `days_90`, `never`                |
| `shell_calm_older_enter`                           | `toggle`                            | `off`, `on`                                                        |
| `shell_calm_older_lead_id`                         | `tap`                               | —                                                                  |
| `shell_calm_older_load_more`                       | `more`                              | —                                                                  |
| `shell_calm_older_owner`                           | `change`                            | `all`, `none`, `owner_left`, `custom`                              |
| `shell_calm_older_search`                          | `tap`, `searched`, `search_cleared` | —                                                                  |
| `shell_calm_older_see_them`                        | `tap`                               | —                                                                  |
| `shell_calm_older_select_all_shown_leads`          | `toggle`                            | `off`, `on`                                                        |
| `shell_calm_older_sheet`                           | `tap`                               | —                                                                  |
| `shell_calm_older_source`                          | `change`                            | `all`, `csv`, `manual`, `meta`, `referral`, `sheet`, `webhook`     |
| `shell_calm_older_stage`                           | `change`                            | `all`, `follow_up`, `interested`, `new`, `not_connected`, `custom` |
| `shell_calm_older_try_again`                       | `tap`                               | —                                                                  |
| `shell_calm_older_undo`                            | `tap`                               | —                                                                  |
| `shell_calm_older_view_setting`                    | `tap`                               | —                                                                  |
| `shell_calm_rail`                                  | `tap`                               | —                                                                  |
| `shell_calm_rail_click`                            | `tap`                               | —                                                                  |
| `shell_calm_rail_foot`                             | `tap`                               | —                                                                  |
| `shell_calm_rail_help`                             | `tap`                               | —                                                                  |
| `shell_calm_rail_alerts`                           | `tap`                               | —                                                                  |
| `shell_calm_rail_panel_toggle`                     | `tap`                               | —                                                                  |
| `shell_calm_rail_you_open`                         | `tap`                               | —                                                                  |
| `shell_calm_rail_you_menu`                         | `open`, `close`                     | —                                                                  |
| `shell_calm_setup_guide`                           | `tap`                               | —                                                                  |
| `shell_command_result_open`                        | `change`                            | `actions`, `calls`, `leads`, `navigation`, `reports`, `settings`   |
| `shell_command_result_quick_action`                | `tap`                               | —                                                                  |
| `shell_command_search`                             | `tap`, `searched`, `search_cleared` | —                                                                  |
| `shell_command_search_clear`                       | `tap`                               | —                                                                  |
| `shell_command_sheet`                              | `tap`, `open`, `close`              | —                                                                  |
| `shell_error_found_go_back`                        | `tap`                               | —                                                                  |
| `shell_error_found_go_to_home`                     | `tap`                               | —                                                                  |
| `shell_error_global_reload_the_app`                | `tap`                               | —                                                                  |
| `shell_error_global_try_again`                     | `tap`                               | —                                                                  |
| `shell_error_main_back_to_home`                    | `tap`                               | —                                                                  |
| `shell_error_main_ring_again`                      | `tap`                               | —                                                                  |
| `shell_guide_overlay_close_guide`                  | `tap`                               | —                                                                  |
| `shell_guide_overlay_link_open`                    | `tap`                               | —                                                                  |
| `shell_guide_overlay_next`                         | `tap`                               | —                                                                  |
| `shell_guide_overlay_previous_guide_step`          | `tap`                               | —                                                                  |
| `shell_guide_overlay_skip_guide`                   | `tap`                               | —                                                                  |
| `shell_help_menu_email_the_ac_team`                | `tap`                               | —                                                                  |
| `shell_help_menu_help`                             | `tap`                               | —                                                                  |
| `shell_help_menu_privacy`                          | `tap`                               | —                                                                  |
| `shell_help_menu_terms`                            | `tap`                               | —                                                                  |
| `shell_inbox_app_add`                              | `tap`                               | —                                                                  |
| `shell_inbox_app_discard`                          | `tap`                               | —                                                                  |
| `shell_layout_choice_back_to_classic`              | `tap`                               | —                                                                  |
| `shell_layout_personal_select`                     | `change`                            | `calm`, `classic`                                                  |
| `shell_layout_team_select`                         | `change`                            | `calm`, `choose`, `classic`                                        |
| `shell_lightbox_account_and_log_out`               | `tap`                               | —                                                                  |
| `shell_lightbox_add_a_lead_a`                      | `tap`                               | —                                                                  |
| `shell_lightbox_area`                              | `tap`                               | —                                                                  |
| `shell_lightbox_ask_dipak`                         | `tap`                               | —                                                                  |
| `shell_lightbox_calls_open`                        | `tap`                               | —                                                                  |
| `shell_lightbox_chats_open`                        | `tap`                               | —                                                                  |
| `shell_lightbox_command_open`                      | `tap`                               | —                                                                  |
| `shell_lightbox_growth`                            | `tap`                               | —                                                                  |
| `shell_lightbox_home`                              | `tap`                               | —                                                                  |
| `shell_lightbox_leads`                             | `tap`                               | —                                                                  |
| `shell_lightbox_link_open`                         | `tap`                               | —                                                                  |
| `shell_lightbox_new_analysis`                      | `tap`                               | —                                                                  |
| `shell_lightbox_open_account`                      | `tap`                               | —                                                                  |
| `shell_lightbox_organisation_settings`             | `tap`                               | —                                                                  |
| `shell_lightbox_panel_new`                         | `tap`                               | —                                                                  |
| `shell_lightbox_place`                             | `tap`                               | —                                                                  |
| `shell_lightbox_place_sub`                         | `tap`                               | —                                                                  |
| `shell_lightbox_recents`                           | `tap`                               | —                                                                  |
| `shell_lightbox_search`                            | `tap`                               | —                                                                  |
| `shell_lightbox_settings`                          | `tap`                               | —                                                                  |
| `shell_lightbox_sign_in`                           | `tap`                               | —                                                                  |
| `shell_lightbox_skip_to_workspace`                 | `tap`                               | —                                                                  |
| `shell_lightbox_switch_to_personal`                | `tap`                               | —                                                                  |
| `shell_lightbox_toggle_collapsed`                  | `tap`                               | —                                                                  |
| `shell_lightbox_view_all_calls`                    | `tap`                               | —                                                                  |
| `shell_lightbox_workspace_sheet`                   | `tap`, `open`, `close`              | —                                                                  |
| `shell_lightbox_workspace_sheet_open`              | `tap`                               | —                                                                  |
| `shell_link_link_open`                             | `tap`                               | —                                                                  |
| `shell_missed_alert_allow`                         | `tap`                               | —                                                                  |
| `shell_missed_alert_close`                         | `tap`                               | —                                                                  |
| `shell_missed_alert_open_it`                       | `tap`                               | —                                                                  |
| `shell_missed_alert_open_settings`                 | `tap`                               | —                                                                  |
| `shell_missed_alert_scrim_dialog`                  | `open`, `close`                     | —                                                                  |
| `shell_missed_alert_skip_for_now`                  | `tap`                               | —                                                                  |
| `shell_missed_alert_turn_on_alerts`                | `tap`                               | —                                                                  |
| `shell_notice_center_close`                        | `tap`                               | —                                                                  |
| `shell_notice_center_copied`                       | `tap`                               | —                                                                  |
| `shell_notice_center_dismiss`                      | `tap`                               | —                                                                  |
| `shell_notice_center_expanded`                     | `tap`                               | —                                                                  |
| `shell_notice_center_open`                         | `tap`                               | —                                                                  |
| `shell_notice_center_report`                       | `tap`                               | —                                                                  |
| `shell_notice_center_run`                          | `tap`                               | —                                                                  |
| `shell_notice_island_dismiss`                      | `close`                             | —                                                                  |
| `shell_older_bulk_restore`                         | `tap`                               | —                                                                  |
| `shell_older_detail_restore`                       | `tap`                               | —                                                                  |
| `shell_older_row_restore`                          | `tap`                               | —                                                                  |
| `shell_older_seller_confirm`                       | `tap`                               | —                                                                  |
| `shell_profile_menu_calls_open`                    | `tap`                               | —                                                                  |
| `shell_profile_menu_edit_my_profile`               | `tap`                               | —                                                                  |
| `shell_profile_menu_email_the_ac_team`             | `tap`                               | —                                                                  |
| `shell_profile_menu_open`                          | `tap`                               | —                                                                  |
| `shell_profile_menu_pricing`                       | `tap`                               | —                                                                  |
| `shell_profile_menu_privacy`                       | `tap`                               | —                                                                  |
| `shell_profile_menu_profile_actions_dialog`        | `open`, `close`                     | —                                                                  |
| `shell_profile_menu_refunds`                       | `tap`                               | —                                                                  |
| `shell_profile_menu_report_a_problem`              | `tap`                               | —                                                                  |
| `shell_profile_menu_sales_xray_menu_theme`         | `change`                            | —                                                                  |
| `shell_profile_menu_settings`                      | `tap`                               | —                                                                  |
| `shell_profile_menu_show_the_report_button`        | `tap`                               | —                                                                  |
| `shell_profile_menu_sign_in`                       | `tap`                               | —                                                                  |
| `shell_profile_menu_sign_out`                      | `tap`                               | —                                                                  |
| `shell_profile_menu_terms`                         | `tap`                               | —                                                                  |
| `shell_quote_chip_play`                            | `tap`                               | —                                                                  |
| `shell_recent_call_item_call_name`                 | `tap`                               | —                                                                  |
| `shell_recent_call_item_confirming_delete`         | `tap`                               | —                                                                  |
| `shell_recent_call_item_copy_link`                 | `tap`                               | —                                                                  |
| `shell_recent_call_item_delete_call`               | `tap`                               | —                                                                  |
| `shell_recent_call_item_delete_this_call_and_menu` | `open`, `close`                     | —                                                                  |
| `shell_recent_call_item_keep`                      | `tap`                               | —                                                                  |
| `shell_recent_call_item_link_open`                 | `tap`                               | —                                                                  |
| `shell_recent_call_item_menu_open`                 | `tap`                               | —                                                                  |
| `shell_recent_call_item_open_in_new_tab`           | `tap`                               | —                                                                  |
| `shell_recent_call_item_rename`                    | `tap`                               | —                                                                  |
| `shell_recents_item_open`                          | `tap`                               | —                                                                  |
| `shell_section_item_open`                          | `tap`                               | —                                                                  |
| `shell_settings_account_menu_dialog`               | `open`, `close`                     | —                                                                  |
| `shell_settings_menu_calls_on_this_phone`          | `tap`                               | —                                                                  |
| `shell_settings_menu_click`                        | `tap`                               | —                                                                  |
| `shell_settings_menu_close`                        | `tap`                               | —                                                                  |
| `shell_settings_menu_organisation_open`            | `tap`                               | —                                                                  |
| `shell_settings_menu_phone_setup`                  | `tap`                               | —                                                                  |
| `shell_settings_menu_quick`                        | `tap`                               | —                                                                  |
| `shell_settings_menu_report_a_bug`                 | `tap`                               | —                                                                  |
| `shell_settings_menu_sign_out`                     | `tap`                               | —                                                                  |
| `shell_settings_menu_view`                         | `tap`                               | —                                                                  |
| `shell_settings_menu_who_gets_new_leads`           | `tap`                               | —                                                                  |
| `shell_settings_menu_you_sheet`                    | `tap`, `open`, `close`              | —                                                                  |
| `shell_signed_out_welcome_or_analyse_a_call`       | `tap`                               | —                                                                  |
| `shell_signed_out_welcome_sign_in`                 | `tap`                               | —                                                                  |
| `shell_theme_toggle`                               | `tap`                               | —                                                                  |
| `shell_toast_dismiss`                              | `tap`                               | —                                                                  |
| `shell_update_provider_not_now`                    | `tap`                               | —                                                                  |
| `shell_update_provider_open_google_play`           | `tap`                               | —                                                                  |
| `shell_updates_bell_filter`                        | `change`                            | `all`, `leads`, `other`, `reports`                                 |
| `shell_updates_bell_mark_all_read`                 | `tap`                               | —                                                                  |
| `shell_updates_bell_notifications`                 | `tap`                               | —                                                                  |
| `shell_updates_bell_notifications_sheet`           | `tap`, `open`, `close`              | —                                                                  |
| `shell_upload_indicator_analysis_open`             | `tap`                               | —                                                                  |
| `shell_upload_indicator_dismiss_upload_status`     | `tap`                               | —                                                                  |
| `shell_upload_indicator_open_call`                 | `tap`                               | —                                                                  |
| `shell_upload_indicator_open_intake`               | `tap`                               | —                                                                  |
| `shell_upload_reask_allow`                         | `tap`                               | —                                                                  |
| `shell_upload_reask_close`                         | `tap`                               | —                                                                  |
| `shell_upload_reask_open_it`                       | `tap`                               | —                                                                  |
| `shell_upload_reask_scrim_dialog`                  | `open`, `close`                     | —                                                                  |
| `shell_upload_reask_skip_for_now`                  | `tap`                               | —                                                                  |
| `shell_upload_reask_try_again`                     | `tap`                               | —                                                                  |
| `shell_upload_reask_turn_uploads_on`               | `tap`                               | —                                                                  |
| `shell_workspace_picker_activate`                  | `tap`                               | `custom`                                                           |
| `shell_workspace_picker_create_an_organisation`    | `tap`                               | —                                                                  |
| `shell_workspace_picker_current`                   | `tap`                               | `custom`                                                           |
| `shell_workspace_picker_join`                      | `tap`                               | `custom`                                                           |
| `shell_workspace_switcher_sign_in`                 | `tap`                               | —                                                                  |
| `shell_workspace_switcher_switch_account_menu`     | `open`, `close`                     | —                                                                  |
| `ui_call_lens_capsule`                             | `tap`                               | —                                                                  |
| `ui_didnt_load_try_again`                          | `tap`                               | —                                                                  |
| `ui_from_before_try_again`                         | `tap`                               | —                                                                  |
| `ui_metric_card_link_open`                         | `tap`                               | —                                                                  |
| `ui_operational_panel`                             | `tap`                               | —                                                                  |
| `ui_picker_close`                                  | `tap`                               | —                                                                  |
| `ui_picker_root`                                   | `tap`                               | —                                                                  |
| `ui_section_boundary_try_again`                    | `tap`                               | —                                                                  |
| `workspace_no_access_main_switch_account`          | `tap`                               | —                                                                  |

### Apps and devices

| Name                                 | Kind  | Values |
| ------------------------------------ | ----- | ------ |
| `apps_copy_value_copied`             | `tap` | —      |
| `apps_main_app_store`                | `tap` | —      |
| `apps_main_check_the_file_sha`       | `tap` | —      |
| `apps_main_contact`                  | `tap` | —      |
| `apps_main_download`                 | `tap` | —      |
| `apps_main_download_for_android`     | `tap` | —      |
| `apps_main_file`                     | `tap` | —      |
| `apps_main_install_on_this_computer` | `tap` | —      |
| `apps_main_privacy`                  | `tap` | —      |
| `apps_main_sales_x_ray`              | `tap` | —      |
| `apps_main_terms`                    | `tap` | —      |

### Ask Dipak

| Name                                              | Kind                                | Values                           |
| ------------------------------------------------- | ----------------------------------- | -------------------------------- |
| `askdipak_answer_blocks_cancel`                   | `tap`                               | —                                |
| `askdipak_answer_blocks_confirm`                  | `tap`                               | —                                |
| `askdipak_answer_blocks_picked`                   | `toggle`                            | `off`, `on`                      |
| `askdipak_answer_blocks_step`                     | `toggle`                            | `off`, `on`                      |
| `askdipak_card_lesson_open`                       | `tap`                               | —                                |
| `askdipak_card_message_blank`                     | `tap`                               | —                                |
| `askdipak_card_message_copy`                      | `tap`                               | —                                |
| `askdipak_card_message_whatsapp`                  | `tap`                               | —                                |
| `askdipak_card_objection_copy`                    | `tap`                               | —                                |
| `askdipak_card_objection_practise`                | `tap`                               | —                                |
| `askdipak_card_price_amount`                      | `tap`                               | —                                |
| `askdipak_card_price_discount`                    | `tap`                               | —                                |
| `askdipak_card_price_months`                      | `tap`                               | —                                |
| `askdipak_card_price_write`                       | `tap`                               | —                                |
| `askdipak_card_quiz_again`                        | `tap`                               | —                                |
| `askdipak_card_quiz_ask`                          | `tap`                               | —                                |
| `askdipak_card_quiz_next`                         | `tap`                               | —                                |
| `askdipak_card_quiz_option`                       | `toggle`                            | `off`, `on`                      |
| `askdipak_card_steps_next`                        | `tap`                               | —                                |
| `askdipak_card_steps_practise`                    | `tap`                               | —                                |
| `askdipak_ask_bar_tools_search_tool`              | `tap`                               | —                                |
| `askdipak_ask_dipak_lesson_library`               | `tap`                               | —                                |
| `askdipak_ask_dipak_pane`                         | `change`                            | `progress`, `saved`              |
| `askdipak_ask_dipak_saved_tool`                   | `tap`                               | —                                |
| `askdipak_ask_dipak_search_tool`                  | `tap`                               | —                                |
| `askdipak_ask_dipak_try_again`                    | `tap`                               | —                                |
| `askdipak_bits_back`                              | `tap`                               | —                                |
| `askdipak_bits_link_open`                         | `tap`                               | —                                |
| `askdipak_chat_close_history`                     | `tap`                               | —                                |
| `askdipak_chat_conversation_history_dialog`       | `open`, `close`                     | —                                |
| `askdipak_chat_history_actions_menu`              | `open`, `close`                     | —                                |
| `askdipak_chat_history_conversation_title`        | `tap`                               | —                                |
| `askdipak_chat_history_expand`                    | `tap`                               | —                                |
| `askdipak_chat_history_explore_lessons`           | `tap`                               | —                                |
| `askdipak_chat_history_my_missions`               | `tap`                               | —                                |
| `askdipak_chat_history_rename`                    | `tap`                               | —                                |
| `askdipak_chat_history_resume`                    | `tap`                               | —                                |
| `askdipak_chat_history_save_title`                | `tap`                               | —                                |
| `askdipak_chat_history_saved_lessons`             | `tap`                               | —                                |
| `askdipak_chat_history_saved_only`                | `toggle`                            | `off`, `on`                      |
| `askdipak_chat_history_start_new_chat`            | `tap`                               | —                                |
| `askdipak_chat_home_about_ask_dipak`              | `tap`                               | —                                |
| `askdipak_chat_home_back_to_ask_dipak`            | `tap`                               | —                                |
| `askdipak_chat_home_dismiss_daily_challenge`      | `tap`                               | —                                |
| `askdipak_chat_home_history`                      | `tap`                               | —                                |
| `askdipak_chat_home_new_chat`                     | `tap`                               | —                                |
| `askdipak_chat_home_resume_latest_messages`       | `tap`                               | —                                |
| `askdipak_chat_home_retry`                        | `tap`                               | —                                |
| `askdipak_chat_home_retry_loading`                | `tap`                               | —                                |
| `askdipak_chat_home_send`                         | `tap`                               | —                                |
| `askdipak_chat_home_start`                        | `tap`                               | —                                |
| `askdipak_chat_message_copied`                    | `tap`                               | —                                |
| `askdipak_chat_message_lesson_open`               | `tap`                               | —                                |
| `askdipak_chat_message_more_from_dipak`           | `tap`                               | —                                |
| `askdipak_chat_message_other`                     | `tap`                               | —                                |
| `askdipak_chat_message_show_full_reply`           | `tap`                               | —                                |
| `askdipak_chat_message_suggestion`                | `tap`                               | —                                |
| `askdipak_chat_welcome_all_chats`                 | `tap`                               | —                                |
| `askdipak_chat_welcome_ask`                       | `tap`                               | —                                |
| `askdipak_chat_welcome_continue`                  | `tap`                               | —                                |
| `askdipak_chat_welcome_what_should_i_improve`     | `tap`                               | —                                |
| `askdipak_combined_checkin_answers`               | `change`                            | `no`, `not_yet`, `partly`, `yes` |
| `askdipak_combined_checkin_skip`                  | `tap`                               | —                                |
| `askdipak_combined_checkin_unpin`                 | `tap`                               | —                                |
| `askdipak_composer_language`                      | `change`                            | `english`, `hindi`, `marathi`    |
| `askdipak_composer_mode`                          | `change`                            | `chat`, `mentor`                 |
| `askdipak_history_delete_cancel`                  | `tap`                               | —                                |
| `askdipak_history_delete_confirm`                 | `tap`                               | —                                |
| `askdipak_history_delete_open`                    | `tap`                               | —                                |
| `askdipak_history_rename_cancel`                  | `tap`                               | —                                |
| `askdipak_history_search`                         | `tap`, `searched`, `search_cleared` | —                                |
| `askdipak_home_desk_continue_card`                | `tap`                               | —                                |
| `askdipak_home_desk_mission_ask`                  | `tap`                               | —                                |
| `askdipak_learning_home_all_practice_formats`     | `tap`                               | —                                |
| `askdipak_learning_home_ask`                      | `tap`                               | —                                |
| `askdipak_learning_home_category_open`            | `tap`                               | —                                |
| `askdipak_learning_home_continue_learning`        | `tap`                               | —                                |
| `askdipak_learning_home_daily_2_minute_challenge` | `tap`                               | —                                |
| `askdipak_learning_home_dismiss_daily_challenge`  | `tap`                               | —                                |
| `askdipak_learning_home_from_your_last_call`      | `tap`                               | —                                |
| `askdipak_learning_home_lesson_open`              | `tap`                               | —                                |
| `askdipak_learning_home_missions_open`            | `tap`                               | —                                |
| `askdipak_learning_home_my_growth`                | `tap`                               | —                                |
| `askdipak_learning_home_open_chat`                | `tap`                               | —                                |
| `askdipak_learning_home_read_more`                | `tap`                               | —                                |
| `askdipak_learning_home_real_call_challenge`      | `tap`                               | —                                |
| `askdipak_learning_home_saved_answers`            | `tap`                               | —                                |
| `askdipak_learning_home_saved_lessons`            | `tap`                               | —                                |
| `askdipak_learning_home_scenario_and_three`       | `tap`                               | —                                |
| `askdipak_learning_home_search_lessons`           | `tap`                               | —                                |
| `askdipak_learning_home_start_roleplay`           | `tap`                               | —                                |
| `askdipak_learning_home_start_training`           | `tap`                               | —                                |
| `askdipak_lesson_compare`                         | `tap`                               | —                                |
| `askdipak_lesson_deep`                            | `tap`                               | —                                |
| `askdipak_lesson_jump`                            | `tap`                               | —                                |
| `askdipak_lesson_mark_mission`                    | `toggle`                            | `off`, `on`                      |
| `askdipak_lesson_mcq`                             | `toggle`                            | `off`, `on`                      |
| `askdipak_lesson_peek`                            | `tap`                               | —                                |
| `askdipak_lesson_retry_lesson`                    | `tap`                               | —                                |
| `askdipak_lesson_toggle`                          | `toggle`                            | `off`, `on`                      |
| `askdipak_lesson_undo_mission`                    | `tap`                               | —                                |
| `askdipak_lesson_video_media`                     | `tap`                               | —                                |
| `askdipak_lesson_video_playing`                   | `tap`                               | —                                |
| `askdipak_lessons_search`                         | `tap`, `searched`, `search_cleared` | —                                |
| `askdipak_mentor_composer_cancel`                 | `tap`                               | —                                |
| `askdipak_mentor_composer_draft`                  | `tap`                               | —                                |
| `askdipak_mentor_composer_speak`                  | `toggle`                            | `off`, `on`                      |
| `askdipak_mentor_home_activate`                   | `tap`                               | —                                |
| `askdipak_mentor_home_ai_mode`                    | `toggle`                            | `off`, `on`                      |
| `askdipak_mentor_home_compared`                   | `tap`                               | —                                |
| `askdipak_mentor_home_deep`                       | `tap`                               | —                                |
| `askdipak_mentor_home_diagnosis`                  | `tap`                               | —                                |
| `askdipak_mentor_home_end_practice`               | `tap`                               | —                                |
| `askdipak_mentor_home_full_lesson`                | `tap`                               | —                                |
| `askdipak_mentor_home_new_question`               | `tap`                               | —                                |
| `askdipak_mentor_home_not_now`                    | `tap`                               | —                                |
| `askdipak_mentor_home_picked`                     | `tap`                               | —                                |
| `askdipak_mentor_home_pin`                        | `tap`                               | —                                |
| `askdipak_mentor_home_question`                   | `tap`                               | —                                |
| `askdipak_mentor_home_skip_for_now`               | `tap`                               | —                                |
| `askdipak_mission_checkin_answer`                 | `tap`                               | `no`, `yes`                      |
| `askdipak_mission_practice_answer`                | `tap`                               | `no_opportunity`, `yes`          |
| `askdipak_missions_activate`                      | `tap`                               | —                                |
| `askdipak_missions_follow`                        | `tap`                               | —                                |
| `askdipak_missions_make_active`                   | `tap`                               | —                                |
| `askdipak_missions_not_yet`                       | `tap`                               | —                                |
| `askdipak_missions_partly`                        | `tap`                               | —                                |
| `askdipak_missions_reload`                        | `tap`                               | —                                |
| `askdipak_reply_action`                           | `tap`                               | —                                |
| `askdipak_reply_actions_copied`                   | `tap`                               | —                                |
| `askdipak_reply_actions_listen`                   | `toggle`                            | `off`, `on`                      |
| `askdipak_reply_actions_more_answer_actions`      | `tap`                               | —                                |
| `askdipak_reply_actions_pin`                      | `tap`                               | —                                |
| `askdipak_reply_reply_actions_sheet`              | `tap`, `open`, `close`              | —                                |
| `askdipak_reply_save`                             | `toggle`                            | `off`, `on`                      |
| `askdipak_script_copy_all`                        | `tap`                               | —                                |
| `askdipak_script_copy_line`                       | `tap`                               | —                                |
| `askdipak_send`                                   | `submit`                            | —                                |

### Call analysis and upload

| Name                                           | Kind                             | Values                     |
| ---------------------------------------------- | -------------------------------- | -------------------------- |
| `analyse_all_control_main_analyse_all`         | `tap`                            | —                          |
| `analyse_all_control_main_close`               | `tap`                            | —                          |
| `analyse_all_control_main_dialog`              | `tap`, `open`, `close`           | —                          |
| `analyse_all_control_main_done`                | `tap`                            | —                          |
| `analyse_all_control_main_start`               | `tap`                            | —                          |
| `analyse_all_control_main_stop`                | `tap`                            | —                          |
| `analysis_availability_contact_the_ac_team`    | `tap`                            | —                          |
| `analysis_bulk_confirmation_cancel`            | `tap`                            | —                          |
| `analysis_bulk_running_cancel`                 | `tap`                            | —                          |
| `analysis_dashboard_action_open`               | `tap`                            | —                          |
| `analysis_dashboard_panels_expand`             | `tap`                            | —                          |
| `analysis_dashboard_panels_explore_a_sample`   | `tap`                            | —                          |
| `analysis_dashboard_panels_view_all`           | `tap`                            | —                          |
| `analysis_hero_get_more_minutes`               | `tap`                            | —                          |
| `analysis_new_activate`                        | `tap`                            | —                          |
| `analysis_new_calls_open`                      | `tap`                            | —                          |
| `analysis_new_choose_file`                     | `tap`                            | —                          |
| `analysis_new_handle_file_change`              | `tap`                            | —                          |
| `analysis_new_upload_audio_file_dropzone`      | `tap`                            | —                          |
| `analysis_processing_call_actions`             | `tap`                            | —                          |
| `analysis_processing_delete_call`              | `tap`                            | —                          |
| `analysis_processing_keep_call`                | `tap`                            | —                          |
| `analysis_processing_more_actions`             | `tap`                            | —                          |
| `analysis_processing_open_report`              | `tap`                            | —                          |
| `analysis_recent_call_open`                    | `tap`                            | —                          |
| `analysis_retry_status_privacy_terms`          | `tap`                            | —                          |
| `analysis_retry_status_retry`                  | `tap`                            | —                          |
| `analysis_sample_report_add_your_first_lead`   | `tap`                            | —                          |
| `analysis_studio_all_states`                   | `tap`                            | —                          |
| `analysis_studio_analyse_again`                | `tap`                            | —                          |
| `analysis_studio_analyse_another_call`         | `tap`                            | —                          |
| `analysis_studio_approve_plan`                 | `tap`                            | —                          |
| `analysis_studio_audio`                        | `tap`                            | —                          |
| `analysis_studio_change_selected_call`         | `tap`                            | —                          |
| `analysis_studio_check_again`                  | `tap`                            | —                          |
| `analysis_studio_choose_a_file`                | `tap`                            | —                          |
| `analysis_studio_choose_sales_call_audio`      | `tap`                            | —                          |
| `analysis_studio_copied`                       | `tap`                            | —                          |
| `analysis_studio_delete_call`                  | `tap`                            | —                          |
| `analysis_studio_delete_confirm`               | `tap`                            | —                          |
| `analysis_studio_delete_recording_and_report`  | `tap`                            | —                          |
| `analysis_studio_dialog`                       | `open`, `close`                  | —                          |
| `analysis_studio_dismiss`                      | `tap`                            | —                          |
| `analysis_studio_email_the_ac_team`            | `tap`                            | —                          |
| `analysis_studio_enter`                        | `toggle`                         | `off`, `on`                |
| `analysis_studio_error`                        | `tap`                            | —                          |
| `analysis_studio_expand`                       | `tap`                            | —                          |
| `analysis_studio_forget_this_saved_call`       | `tap`                            | —                          |
| `analysis_studio_fresh_plan`                   | `tap`                            | —                          |
| `analysis_studio_get_more_minutes`             | `tap`                            | —                          |
| `analysis_studio_keep_call`                    | `tap`                            | —                          |
| `analysis_studio_next_state`                   | `tap`                            | —                          |
| `analysis_studio_open_the_live_call`           | `tap`                            | —                          |
| `analysis_studio_playback_expanded`            | `tap`                            | —                          |
| `analysis_studio_preview_recording`            | `tap`                            | —                          |
| `analysis_studio_previous_state`               | `tap`                            | —                          |
| `analysis_studio_privacy_details`              | `tap`                            | —                          |
| `analysis_studio_privacy_policy`               | `tap`                            | —                          |
| `analysis_studio_refresh_and_continue`         | `tap`                            | —                          |
| `analysis_studio_report_language`              | `tap`, `change`                  | `hi_deva_en`, `mr_deva_en` |
| `analysis_studio_review_controls`              | `tap`                            | —                          |
| `analysis_studio_save_to_my_account`           | `tap`                            | —                          |
| `analysis_studio_sign_in`                      | `tap`                            | —                          |
| `analysis_studio_sign_in_to_recover`           | `tap`                            | —                          |
| `analysis_studio_start_a_new_call`             | `tap`                            | —                          |
| `analysis_studio_start_analysis`               | `tap`                            | —                          |
| `analysis_studio_terms`                        | `tap`                            | —                          |
| `analysis_studio_this_call_s_link`             | `tap`                            | —                          |
| `analysis_studio_upload`                       | `tap`                            | —                          |
| `analysis_studio_view_earlier_report`          | `tap`                            | —                          |
| `analysis_studio_void`                         | `tap`                            | —                          |
| `talk_recorder_delete`                         | `tap`                            | —                          |
| `talk_recorder_pause`                          | `tap`                            | —                          |
| `talk_recorder_settings`                       | `tap`                            | —                          |
| `talk_recorder_start`                          | `tap`                            | —                          |
| `talk_recorder_stop`                           | `tap`                            | —                          |
| `talk_recorder_use`                            | `tap`                            | —                          |
| `analysis_upload_stage_browse`                 | `tap`                            | —                          |
| `analysis_upload_stage_choose_from_input`      | `tap`                            | —                          |
| `analysis_upload_stage_clear_all`              | `tap`                            | —                          |
| `analysis_upload_stage_remove`                 | `tap`                            | —                          |
| `analysis_upload_stage_select`                 | `tap`                            | —                          |
| `bulk_import_preview_main_cancel`              | `tap`                            | —                          |
| `bulk_import_preview_main_file_choose`         | `tap`                            | —                          |
| `bulk_recording_import_item_actions_link_open` | `tap`                            | —                          |
| `bulk_recording_import_item_actions_try_again` | `tap`                            | —                          |
| `bulk_recording_import_main_begin`             | `tap`                            | —                          |
| `bulk_recording_import_main_consent`           | `toggle`                         | `off`, `on`                |
| `bulk_recording_import_main_folders`           | `tap`, `change`, `open`, `close` | `custom`                   |
| `bulk_recording_import_main_pause`             | `tap`                            | —                          |
| `call_engine_facts_cancel`                     | `tap`                            | —                          |
| `call_engine_facts_change`                     | `tap`                            | —                          |
| `call_engine_facts_draft`                      | `tap`                            | —                          |
| `call_engine_facts_save`                       | `submit`                         | —                          |
| `call_engine_facts_what_the_calls_told`        | `tap`                            | —                          |
| `upload_check_main_retry_check`                | `tap`                            | —                          |

### Call report and playback

| Name                                              | Kind                                | Values                                                                              |
| ------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| `call_ai_settings_cancel`                         | `tap`                               | —                                                                                   |
| `call_ai_settings_foot`                           | `tap`                               | —                                                                                   |
| `call_ai_settings_id`                             | `change`                            | —                                                                                   |
| `call_ai_settings_save`                           | `tap`                               | —                                                                                   |
| `call_facts_review_decide`                        | `tap`                               | `accepted`, `rejected`                                                              |
| `dipak_overview_improvement_detail_tabs_tab`      | `change`                            | —                                                                                   |
| `dipak_overview_main_activate`                    | `tap`                               | —                                                                                   |
| `dipak_overview_main_back_to_review_points`       | `tap`                               | —                                                                                   |
| `dipak_overview_main_select_contextual_playback`  | `toggle`                            | `off`, `on`                                                                         |
| `dipak_overview_main_select_evidence`             | `toggle`                            | `off`, `on`                                                                         |
| `dipak_overview_review_block_heading`             | `tap`                               | —                                                                                   |
| `dipak_overview_review_link_open_review`          | `tap`                               | —                                                                                   |
| `dipak_overview_unlock_continue_free`             | `tap`                               | —                                                                                   |
| `key_facts_main_facts_heard_in_this`              | `tap`                               | —                                                                                   |
| `key_facts_main_seek`                             | `tap`                               | —                                                                                   |
| `next_call_plan_main_select_evidence`             | `tap`                               | —                                                                                   |
| `next_call_plan_main_tick`                        | `toggle`                            | `off`, `on`                                                                         |
| `overview_call_visuals_main_seek`                 | `tap`                               | —                                                                                   |
| `overview_call_visuals_main_times_title`          | `tap`                               | —                                                                                   |
| `overview_call_visuals_play_seek`                 | `tap`                               | —                                                                                   |
| `overview_hook_main_clip`                         | `tap`                               | —                                                                                   |
| `overview_hook_main_copied`                       | `tap`                               | —                                                                                   |
| `overview_hook_main_every_number_list_and`        | `tap`                               | —                                                                                   |
| `overview_hook_main_go`                           | `tap`                               | —                                                                                   |
| `overview_hook_main_open`                         | `tap`                               | —                                                                                   |
| `overview_hook_main_promises_to_keep`             | `tap`                               | —                                                                                   |
| `overview_hook_main_questions_may_be_unanswered`  | `tap`                               | —                                                                                   |
| `overview_hook_main_read_the_full_summary`        | `tap`                               | —                                                                                   |
| `overview_hook_main_seek`                         | `tap`                               | —                                                                                   |
| `overview_hook_main_silence_after_a_price`        | `tap`                               | —                                                                                   |
| `overview_hook_main_times_you_talked_over`        | `tap`                               | —                                                                                   |
| `overview_hook_play_chip_play`                    | `tap`                               | —                                                                                   |
| `overview_hook_talk_chart_seek`                   | `tap`                               | —                                                                                   |
| `recording_measurements_kind_select`              | `change`                            | `dbfs`, `f0_hz`                                                                     |
| `recording_measurements_main_expand`              | `tap`                               | —                                                                                   |
| `recording_measurements_main_state`               | `tap`                               | —                                                                                   |
| `recording_measurements_measurement_channel`      | `tap`, `change`, `open`, `close`    | —                                                                                   |
| `recording_measurements_measurement_chart_cursor` | `tap`                               | —                                                                                   |
| `replay_strip_main_activate`                      | `toggle`                            | `off`, `on`                                                                         |
| `replay_strip_main_marker`                        | `tap`                               | —                                                                                   |
| `report_audio_dock_hide_player`                   | `tap`                               | —                                                                                   |
| `report_audio_dock_seek_recording`                | `tap`                               | —                                                                                   |
| `report_audio_dock_toggle_play`                   | `tap`                               | —                                                                                   |
| `report_audio_mute_toggle`                        | `tap`                               | —                                                                                   |
| `report_audio_speed_cycle`                        | `tap`                               | —                                                                                   |
| `report_big_picture_reload`                       | `tap`                               | —                                                                                   |
| `report_call_coaching_attempt`                    | `tap`                               | —                                                                                   |
| `report_call_coaching_mine_across`                | `tap`                               | —                                                                                   |
| `report_call_coaching_open`                       | `tap`                               | —                                                                                   |
| `report_call_coaching_open_full`                  | `tap`                               | —                                                                                   |
| `report_call_flow_expand`                         | `tap`                               | —                                                                                   |
| `report_call_outcome_amount`                      | `tap`                               | —                                                                                   |
| `report_call_outcome_choose`                      | `change`                            | `follow_up`, `lost`, `no_decision`, `won`                                           |
| `report_call_outcome_currency_example`            | `tap`                               | —                                                                                   |
| `report_call_outcome_date`                        | `tap`                               | —                                                                                   |
| `report_call_outcome_reason`                      | `tap`                               | —                                                                                   |
| `report_call_outcome_reload`                      | `tap`                               | —                                                                                   |
| `report_call_outcome_save`                        | `tap`                               | —                                                                                   |
| `report_call_outcome_show_value`                  | `tap`                               | —                                                                                   |
| `report_change_speakers`                          | `tap`                               | —                                                                                   |
| `report_context_go_to_report_section`             | `tap`                               | —                                                                                   |
| `report_deal_coaching_open`                       | `tap`                               | —                                                                                   |
| `report_deal_cta`                                 | `tap`                               | —                                                                                   |
| `report_deal_open_coaching`                       | `tap`                               | —                                                                                   |
| `report_document_activate`                        | `tap`                               | —                                                                                   |
| `report_document_coaching_open`                   | `tap`                               | —                                                                                   |
| `report_document_download_word`                   | `tap`                               | —                                                                                   |
| `report_document_heading`                         | `tap`                               | —                                                                                   |
| `report_document_play`                            | `toggle`                            | `off`, `on`                                                                         |
| `report_document_prospects_open`                  | `tap`                               | —                                                                                   |
| `report_explorer_section_select`                  | `change`                            | `analysis`, `coaching`, `outcome`, `overview`, `prospect_information`, `transcript` |
| `report_factors_expand`                           | `tap`                               | —                                                                                   |
| `report_header_about_this_report`                 | `tap`                               | —                                                                                   |
| `report_header_analyse_another_call`              | `tap`                               | —                                                                                   |
| `report_header_contact_the_ac_team`               | `tap`                               | —                                                                                   |
| `report_header_copied`                            | `tap`                               | —                                                                                   |
| `report_header_delete_call`                       | `tap`                               | —                                                                                   |
| `report_header_download_report`                   | `tap`                               | —                                                                                   |
| `report_header_link_open`                         | `tap`                               | —                                                                                   |
| `report_header_more_report_actions`               | `tap`                               | —                                                                                   |
| `report_header_open_transcript_reader`            | `tap`                               | —                                                                                   |
| `report_header_rename_call`                       | `tap`                               | —                                                                                   |
| `report_header_sign_in_to_save`                   | `tap`                               | —                                                                                   |
| `report_header_transcript`                        | `tap`                               | —                                                                                   |
| `report_kit_clip_context`                         | `toggle`                            | `off`, `on`                                                                         |
| `report_kit_copied`                               | `tap`                               | —                                                                                   |
| `report_kit_open`                                 | `tap`                               | —                                                                                   |
| `report_kit_play`                                 | `toggle`                            | `off`, `on`                                                                         |
| `report_kit_unlock_with_a_free`                   | `tap`                               | —                                                                                   |
| `report_label_editor_cancel`                      | `tap`                               | —                                                                                   |
| `report_label_editor_clear_name`                  | `tap`                               | —                                                                                   |
| `report_label_editor_draft`                       | `tap`                               | —                                                                                   |
| `report_label_editor_refresh`                     | `tap`                               | —                                                                                   |
| `report_label_editor_rename_call`                 | `tap`                               | —                                                                                   |
| `report_label_editor_save`                        | `submit`                            | —                                                                                   |
| `report_map_choose_lens`                          | `toggle`                            | `off`, `on`                                                                         |
| `report_map_no`                                   | `tap`                               | —                                                                                   |
| `report_map_select_evidence`                      | `tap`                               | —                                                                                   |
| `report_map_speaker`                              | `tap`                               | —                                                                                   |
| `report_map_yes`                                  | `tap`                               | —                                                                                   |
| `report_modes_activate`                           | `toggle`                            | `off`, `on`                                                                         |
| `report_modes_change_view`                        | `toggle`                            | `off`, `on`                                                                         |
| `report_modes_hide_back`                          | `tap`                               | —                                                                                   |
| `report_modes_link_open`                          | `tap`                               | —                                                                                   |
| `report_modes_more`                               | `tap`                               | —                                                                                   |
| `report_modes_return_to_origin`                   | `tap`                               | —                                                                                   |
| `report_moments_all`                              | `tap`                               | —                                                                                   |
| `report_moments_filter`                           | `toggle`                            | `off`, `on`                                                                         |
| `report_moments_jump`                             | `tap`                               | —                                                                                   |
| `report_moments_select_evidence`                  | `toggle`                            | `off`, `on`                                                                         |
| `report_moments_toggle`                           | `tap`                               | —                                                                                   |
| `report_raw_data_csv`                             | `tap`                               | —                                                                                   |
| `report_raw_data_json`                            | `tap`                               | —                                                                                   |
| `report_raw_data_search`                          | `tap`, `searched`, `search_cleared` | —                                                                                   |
| `report_raw_data_seek`                            | `tap`                               | —                                                                                   |
| `report_scroll_rail_back_to_top`                  | `tap`                               | —                                                                                   |
| `report_scroll_rail_jump_to`                      | `tap`                               | —                                                                                   |
| `report_sections_select`                          | `change`                            | `analysis`, `coaching`, `outcome`, `overview`, `prospect_information`, `transcript` |
| `report_shared_activate`                          | `tap`                               | —                                                                                   |
| `report_shared_login_open`                        | `tap`                               | —                                                                                   |
| `report_signals_activate`                         | `tap`                               | —                                                                                   |
| `report_signals_longest_answer_play`              | `tap`                               | —                                                                                   |
| `report_signals_moment_play`                      | `tap`                               | —                                                                                   |
| `report_signals_next_step_play`                   | `tap`                               | —                                                                                   |
| `report_signals_peak_play`                        | `tap`                               | —                                                                                   |
| `report_signals_seek`                             | `tap`                               | —                                                                                   |
| `report_signals_tick`                             | `toggle`                            | `off`, `on`                                                                         |
| `report_skills_coaching_open`                     | `tap`                               | —                                                                                   |
| `report_skills_expand`                            | `tap`                               | —                                                                                   |
| `report_skills_more`                              | `tap`                               | —                                                                                   |
| `report_speaker_profile_edit`                     | `tap`                               | —                                                                                   |
| `report_studio_accept_processing_plan`            | `tap`                               | —                                                                                   |
| `report_studio_activate`                          | `tap`                               | —                                                                                   |
| `report_studio_analyze`                           | `tap`                               | —                                                                                   |
| `report_studio_audio`                             | `tap`                               | —                                                                                   |
| `report_studio_choose_a_call_to`                  | `tap`                               | —                                                                                   |
| `report_studio_choose_another_recording`          | `tap`                               | —                                                                                   |
| `report_studio_choose_sales_call_audio`           | `tap`                               | —                                                                                   |
| `report_studio_close_saved_call`                  | `tap`                               | —                                                                                   |
| `report_studio_consent`                           | `toggle`                            | `off`, `on`                                                                         |
| `report_studio_continue_with_private_upload`      | `tap`                               | —                                                                                   |
| `report_studio_details`                           | `tap`                               | —                                                                                   |
| `report_studio_how_the_call_analysis`             | `tap`                               | —                                                                                   |
| `report_studio_open_report`                       | `toggle`                            | `off`, `on`                                                                         |
| `report_studio_plan_consent`                      | `toggle`                            | `off`, `on`                                                                         |
| `report_studio_prepare`                           | `tap`                               | —                                                                                   |
| `report_studio_press_clip`                        | `tap`, `toggle`                     | `off`, `on`                                                                         |
| `report_studio_refresh_history`                   | `tap`                               | —                                                                                   |
| `report_studio_remove_selected_call`              | `tap`                               | —                                                                                   |
| `report_studio_request_a_fresh_plan`              | `tap`                               | —                                                                                   |
| `report_studio_restart`                           | `tap`                               | —                                                                                   |
| `report_studio_sales_xray_home`                   | `tap`                               | —                                                                                   |
| `report_studio_saved_calls`                       | `tap`                               | —                                                                                   |
| `report_studio_sign_in_with_ac`                   | `tap`                               | —                                                                                   |
| `report_transcript_pagination`                    | `tap`                               | —                                                                                   |
| `report_transcript_search`                        | `tap`, `searched`, `search_cleared` | —                                                                                   |
| `report_transcript_segment`                       | `tap`                               | —                                                                                   |
| `report_transcript_speaker_filter_label`          | `tap`, `change`, `open`, `close`    | `all`                                                                               |
| `report_transcript_summary`                       | `tap`                               | —                                                                                   |
| `report_visuals_expand`                           | `tap`                               | —                                                                                   |
| `report_visuals_pin`                              | `toggle`                            | `off`, `on`                                                                         |
| `report_visuals_play`                             | `toggle`                            | `off`, `on`                                                                         |
| `report_worked_didnt_link_open`                   | `tap`                               | —                                                                                   |
| `report_worked_didnt_more`                        | `tap`                               | —                                                                                   |
| `sales_skills_main_activate`                      | `tap`                               | —                                                                                   |
| `sales_skills_main_choose`                        | `change`                            | —                                                                                   |
| `sales_skills_main_next_skill`                    | `tap`                               | —                                                                                   |
| `sales_skills_main_previous_skill`                | `tap`                               | —                                                                                   |
| `speaker_editor_main_activate`                    | `toggle`                            | `off`, `on`                                                                         |
| `speaker_editor_main_cancel`                      | `tap`                               | —                                                                                   |
| `speaker_editor_main_editor_dialog`               | `open`, `close`                     | —                                                                                   |
| `speaker_editor_main_name`                        | `tap`                               | —                                                                                   |
| `speaker_editor_main_pick_role`                   | `change`                            | `other`, `prospect`, `salesperson`, `you`                                           |
| `speaker_editor_main_role`                        | `tap`, `change`, `open`, `close`    | `other`, `prospect`, `salesperson`, `you`                                           |
| `speaker_editor_main_save`                        | `submit`                            | —                                                                                   |
| `speaker_editor_main_search`                      | `tap`, `searched`, `search_cleared` | —                                                                                   |
| `speaker_server_profiles_main_changing`           | `tap`                               | —                                                                                   |
| `speaker_server_profiles_main_check`              | `tap`                               | —                                                                                   |
| `speaker_server_profiles_main_check_speakers`     | `tap`                               | —                                                                                   |
| `speaker_server_profiles_main_choose`             | `toggle`                            | `off`, `on`                                                                         |
| `speaker_server_profiles_main_not_now`            | `tap`                               | —                                                                                   |
| `speaker_server_profiles_main_rename`             | `tap`                               | —                                                                                   |
| `speaker_server_profiles_main_save`               | `tap`                               | —                                                                                   |
| `transcript_reader_main_clear_search`             | `tap`                               | —                                                                                   |
| `transcript_reader_main_close_transcript_reader`  | `tap`                               | —                                                                                   |
| `transcript_reader_main_dismiss_error`            | `tap`                               | —                                                                                   |
| `transcript_reader_main_filter_by_speaker`        | `tap`, `change`, `open`, `close`    | `all`                                                                               |
| `transcript_reader_main_jump_to_moment`           | `tap`, `change`, `open`, `close`    | —                                                                                   |
| `transcript_reader_main_next_match`               | `tap`                               | —                                                                                   |
| `transcript_reader_main_play`                     | `tap`                               | —                                                                                   |
| `transcript_reader_main_previous_match`           | `tap`                               | —                                                                                   |
| `transcript_reader_main_search`                   | `tap`, `searched`, `search_cleared` | —                                                                                   |
| `transcript_reader_main_transcript_reader_dialog` | `open`, `close`                     | —                                                                                   |

### Capture setup

| Name                                               | Kind                             | Values        |
| -------------------------------------------------- | -------------------------------- | ------------- |
| `capture_guard_health_allow`                       | `tap`                            | —             |
| `capture_guard_health_check_again`                 | `tap`                            | —             |
| `capture_guard_health_choose_folder`               | `tap`                            | —             |
| `capture_guard_health_fix_battery`                 | `tap`                            | —             |
| `capture_guard_health_open_company_settings`       | `tap`                            | —             |
| `capture_guard_health_open_leads`                  | `tap`                            | —             |
| `capture_guard_health_open_profile`                | `tap`                            | —             |
| `capture_guard_health_phone_settings`              | `tap`                            | —             |
| `capture_guard_health_pick_folder`                 | `tap`                            | —             |
| `capture_guard_health_settings_open`               | `tap`                            | —             |
| `capture_guard_health_try_again`                   | `tap`                            | —             |
| `capture_guard_recording_fix`                      | `tap`                            | —             |
| `capture_guard_recording_health_card_attach_a`     | `tap`                            | —             |
| `capture_guard_recording_health_card_call_uploads` | `tap`                            | —             |
| `capture_guard_recording_health_card_fix`          | `tap`                            | —             |
| `capture_guard_recording_health_card_no_recorder`  | `tap`                            | —             |
| `capture_setup_flow_allow`                         | `tap`                            | —             |
| `capture_setup_flow_allow_upload_notices`          | `tap`                            | —             |
| `capture_setup_flow_choose_the_folder`             | `tap`                            | —             |
| `capture_setup_flow_choose_the_folder_again`       | `tap`                            | —             |
| `capture_setup_flow_choose_the_phone_app`          | `tap`                            | —             |
| `capture_setup_flow_close_call_capture_setup`      | `tap`                            | —             |
| `capture_setup_flow_continue_without_recordings`   | `tap`                            | —             |
| `capture_setup_flow_i_agree`                       | `tap`                            | —             |
| `capture_setup_flow_name`                          | `tap`                            | —             |
| `capture_setup_flow_open_app_info`                 | `tap`                            | —             |
| `capture_setup_flow_open_autostart`                | `tap`                            | —             |
| `capture_setup_flow_open_call_recording_settings`  | `tap`                            | —             |
| `capture_setup_flow_option_98765_43210`            | `tap`                            | —             |
| `capture_setup_flow_page_dialog`                   | `open`, `close`                  | —             |
| `capture_setup_flow_play`                          | `tap`                            | —             |
| `capture_setup_flow_read_what_you_agreed`          | `tap`                            | —             |
| `capture_setup_flow_report_a_problem`              | `tap`                            | —             |
| `capture_setup_flow_save`                          | `tap`                            | —             |
| `capture_setup_flow_set_up_recording`              | `tap`                            | —             |
| `capture_setup_flow_skip`                          | `tap`                            | —             |
| `capture_setup_flow_skip_the_test_call`            | `tap`                            | —             |
| `capture_setup_flow_start_test`                    | `tap`                            | —             |
| `capture_setup_flow_start_working`                 | `tap`                            | —             |
| `capture_setup_flow_switch_back_to`                | `tap`                            | —             |
| `capture_setup_flow_try_again`                     | `tap`                            | —             |
| `capture_setup_flow_turn_uploads_on`               | `tap`                            | —             |
| `capture_setup_flow_up_mark`                       | `tap`                            | —             |
| `capture_setup_flow_upload_using`                  | `tap`, `change`, `open`, `close` | `any`, `wifi` |
| `capture_setup_permissions_gate_page_dialog`       | `open`, `close`                  | —             |
| `capture_setup_recording_check_fix`                | `tap`                            | —             |
| `capture_setup_recording_check_leads_open`         | `tap`                            | —             |
| `capture_setup_recording_check_not_now`            | `tap`                            | —             |
| `capture_setup_recording_check_open`               | `tap`                            | —             |
| `capture_setup_recording_check_turn_on`            | `tap`                            | —             |
| `capture_setup_walk_activate`                      | `tap`                            | —             |
| `capture_setup_walk_back`                          | `tap`                            | —             |
| `capture_setup_walk_close_phone_setup`             | `tap`                            | —             |
| `capture_setup_walk_later`                         | `tap`                            | —             |
| `capture_setup_walk_prime_chime`                   | `tap`                            | —             |
| `capture_setup_walk_read_the_full_terms`           | `tap`                            | —             |
| `capture_setup_walk_skip_anyway`                   | `tap`                            | —             |
| `capture_setup_walk_write_key`                     | `tap`                            | —             |

### Chats

| Name                                      | Kind                                | Values                                      |
| ----------------------------------------- | ----------------------------------- | ------------------------------------------- |
| `chats_ai_chip_ask`                       | `tap`                               | —                                           |
| `chats_ai_turn`                           | `tap`, `change`                     | `done`, `give`, `keep`, `take`              |
| `chats_composer_message`                  | `tap`                               | —                                           |
| `chats_composer_send`                     | `tap`                               | —                                           |
| `chats_desk_desk_open`                    | `tap`                               | —                                           |
| `chats_desk_open_chats`                   | `tap`                               | —                                           |
| `chats_filter_channel`                    | `tap`, `change`, `open`, `close`    | `all`, `instagram`, `messenger`, `whatsapp` |
| `chats_filter_owner`                      | `tap`, `change`, `open`, `close`    | `all`, `mine`, `unassigned`                 |
| `chats_filter_search`                     | `tap`, `searched`, `search_cleared` | —                                           |
| `chats_filter_search_clear`               | `tap`                               | —                                           |
| `chats_filter_search_open`                | `tap`                               | —                                           |
| `chats_filter_waiting`                    | `change`, `toggle`                  | `all`, `waiting`                            |
| `chats_follow_up_set`                     | `tap`                               | —                                           |
| `chats_lead_add_a_note`                   | `tap`                               | —                                           |
| `chats_lead_call`                         | `tap`                               | —                                           |
| `chats_lead_close_the_lead`               | `tap`                               | —                                           |
| `chats_lead_email_open`                   | `tap`                               | —                                           |
| `chats_lead_lead_sheet`                   | `tap`, `open`, `close`              | —                                           |
| `chats_lead_open_the_full_lead`           | `tap`                               | —                                           |
| `chats_lead_phone_call`                   | `tap`                               | —                                           |
| `chats_lead_save`                         | `tap`                               | —                                           |
| `chats_lead_try_again`                    | `tap`                               | —                                           |
| `chats_line_act`                          | `tap`                               | `let_ai`, `send_ready`                      |
| `chats_line_close`                        | `tap`                               | —                                           |
| `chats_line_open`                         | `tap`                               | —                                           |
| `chats_message_media_async`               | `tap`                               | —                                           |
| `chats_message_media_audio`               | `tap`                               | —                                           |
| `chats_message_media_file`                | `tap`                               | —                                           |
| `chats_message_media_sheet`               | `tap`, `open`, `close`              | —                                           |
| `chats_message_media_video`               | `tap`                               | —                                           |
| `chats_owner_assign`                      | `tap`                               | —                                           |
| `chats_owner_picker`                      | `open`, `close`                     | —                                           |
| `chats_owner_picker_open`                 | `tap`                               | —                                           |
| `chats_owner_search`                      | `tap`, `searched`, `search_cleared` | —                                           |
| `chats_ready_edit`                        | `tap`                               | —                                           |
| `chats_ready_own`                         | `tap`                               | —                                           |
| `chats_ready_send`                        | `tap`                               | —                                           |
| `chats_route_set_up_an_organisation_open` | `tap`                               | —                                           |
| `chats_route_try_again_open`              | `tap`                               | —                                           |
| `chats_template_composer_how_they_agreed` | `tap`                               | —                                           |
| `chats_template_composer_save`            | `tap`                               | —                                           |
| `chats_template_composer_send`            | `tap`                               | —                                           |
| `chats_template_composer_template`        | `tap`, `change`, `open`, `close`    | `custom`                                    |
| `chats_template_composer_values`          | `tap`                               | —                                           |
| `chats_thread_back_to_chats`              | `tap`                               | —                                           |
| `chats_thread_lead`                       | `toggle`                            | `off`, `on`                                 |
| `chats_thread_list_connect_whats_app`     | `tap`                               | —                                           |
| `chats_thread_list_message_a_lead`        | `tap`                               | —                                           |
| `chats_thread_list_show_all_chats`        | `tap`                               | —                                           |
| `chats_thread_open`                       | `tap`                               | —                                           |
| `chats_thread_send_again`                 | `tap`                               | —                                           |
| `chats_thread_try_again`                  | `tap`                               | —                                           |

### Coaching

| Name                                          | Kind                                | Values                                                                                                                                         |
| --------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `coaching_call_mine_across`                   | `tap`                               | —                                                                                                                                              |
| `coaching_call_not_ready_open`                | `tap`                               | —                                                                                                                                              |
| `coaching_call_open_report`                   | `tap`                               | —                                                                                                                                              |
| `coaching_call_row`                           | `tap`                               | —                                                                                                                                              |
| `coaching_call_title`                         | `tap`                               | —                                                                                                                                              |
| `coaching_calls_clear_search`                 | `tap`                               | —                                                                                                                                              |
| `coaching_calls_expanded`                     | `tap`                               | —                                                                                                                                              |
| `coaching_calls_filter`                       | `change`                            | `all`, `skill`                                                                                                                                 |
| `coaching_calls_finding`                      | `tap`, `change`, `open`, `close`    | `all`, `no_suggestion`, `suggested`                                                                                                            |
| `coaching_calls_report`                       | `tap`                               | —                                                                                                                                              |
| `coaching_calls_row`                          | `tap`                               | —                                                                                                                                              |
| `coaching_calls_search`                       | `tap`, `searched`, `search_cleared` | —                                                                                                                                              |
| `coaching_evidence_player_call_label`         | `tap`                               | —                                                                                                                                              |
| `coaching_evidence_player_expanded`           | `tap`                               | —                                                                                                                                              |
| `coaching_evidence_player_play`               | `toggle`, `tap`                     | `off`, `on`                                                                                                                                    |
| `coaching_evidence_player_quote_open`         | `tap`                               | —                                                                                                                                              |
| `coaching_focus_feedback`                     | `toggle`                            | `agree`, `not_completely`                                                                                                                      |
| `coaching_focus_jump`                         | `tap`                               | `evidence`, `lesson`, `mission`                                                                                                                |
| `coaching_guide_back`                         | `tap`                               | —                                                                                                                                              |
| `coaching_guide_empty_open`                   | `tap`                               | —                                                                                                                                              |
| `coaching_guide_entry_guide_open`             | `tap`                               | —                                                                                                                                              |
| `coaching_guide_go`                           | `tap`                               | —                                                                                                                                              |
| `coaching_guide_link_open`                    | `tap`                               | —                                                                                                                                              |
| `coaching_guide_loading_back`                 | `tap`                               | —                                                                                                                                              |
| `coaching_guide_waiting_open`                 | `tap`                               | —                                                                                                                                              |
| `coaching_main_back`                          | `tap`                               | —                                                                                                                                              |
| `coaching_main_coaching_open`                 | `tap`                               | —                                                                                                                                              |
| `coaching_main_empty_open`                    | `tap`                               | —                                                                                                                                              |
| `coaching_main_sections`                      | `change`                            | `me`, `team`                                                                                                                                   |
| `coaching_media_player_expand`                | `tap`                               | —                                                                                                                                              |
| `coaching_media_player_get_full`              | `tap`                               | —                                                                                                                                              |
| `coaching_media_player_link_open`             | `tap`                               | —                                                                                                                                              |
| `coaching_media_player_takeaways`             | `tap`                               | —                                                                                                                                              |
| `coaching_media_player_toggle`                | `tap`                               | —                                                                                                                                              |
| `coaching_media_slide_move`                   | `tap`                               | `next`, `previous`                                                                                                                             |
| `coaching_my_activate`                        | `tap`                               | —                                                                                                                                              |
| `coaching_my_coaching_open`                   | `tap`                               | —                                                                                                                                              |
| `coaching_my_expand`                          | `tap`                               | —                                                                                                                                              |
| `coaching_my_how`                             | `tap`                               | —                                                                                                                                              |
| `coaching_my_new_open`                        | `tap`                               | —                                                                                                                                              |
| `coaching_rep_call_coaching_open`             | `tap`                               | —                                                                                                                                              |
| `coaching_rep_call_links_coaching_calls_open` | `tap`                               | —                                                                                                                                              |
| `coaching_rep_report_open`                    | `tap`                               | —                                                                                                                                              |
| `coaching_result_body_failed_open`            | `tap`                               | —                                                                                                                                              |
| `coaching_result_body_try_again`              | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_answer`                  | `toggle`                            | `off`, `on`                                                                                                                                    |
| `coaching_sharing_ui_cancel`                  | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_coaching_why_open`       | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_loading`                 | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_missed`                  | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_save`                    | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_text`                    | `tap`                               | —                                                                                                                                              |
| `coaching_sharing_ui_toggle`                  | `tap`                               | —                                                                                                                                              |
| `coaching_team_all`                           | `tap`                               | —                                                                                                                                              |
| `coaching_team_clear_filters`                 | `tap`                               | —                                                                                                                                              |
| `coaching_team_coaching_area`                 | `tap`, `change`, `open`, `close`    | `all`, `d01`, `d02`, `d03`, `d04`, `d05`, `d06`, `d07`, `d08`, `d09`, `d10`, `d11`, `d12`, `d13`, `d14`, `d15`, `d16`, `d17`, `d18`, `unknown` |
| `coaching_team_counted`                       | `tap`                               | —                                                                                                                                              |
| `coaching_team_find_reps`                     | `tap`                               | —                                                                                                                                              |
| `coaching_team_insights`                      | `tap`                               | —                                                                                                                                              |
| `coaching_team_row`                           | `tap`                               | —                                                                                                                                              |
| `coaching_team_search`                        | `tap`, `searched`, `search_cleared` | —                                                                                                                                              |
| `coaching_team_sort_reps`                     | `tap`, `change`, `open`, `close`    | `latest`, `name`                                                                                                                               |
| `coaching_ui_full_lesson`                     | `tap`                               | —                                                                                                                                              |
| `coaching_ui_request_clip`                    | `tap`                               | —                                                                                                                                              |

### Developers

| Name                                       | Kind     | Values                                                        |
| ------------------------------------------ | -------- | ------------------------------------------------------------- |
| `developers_code_block_chosen`             | `change` | `curl`, `fetch`, `javascript`, `node`, `python`, `typescript` |
| `developers_code_block_copied`             | `tap`    | —                                                             |
| `developers_main_ai_assistants`            | `tap`    | —                                                             |
| `developers_main_link_open`                | `tap`    | —                                                             |
| `developers_main_open_settings_developers` | `tap`    | —                                                             |
| `developers_main_rest_api`                 | `tap`    | —                                                             |
| `developers_main_sales_x_ray`              | `tap`    | —                                                             |
| `developers_main_settings_developers`      | `tap`    | —                                                             |
| `developers_main_sx_py`                    | `tap`    | —                                                             |
| `developers_main_webhooks`                 | `tap`    | —                                                             |
| `developers_section_link_open`             | `tap`    | —                                                             |

### Feedback and bug reporting

| Name                                               | Kind                   | Values                                                                 |
| -------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------- |
| `feedback_bug_advanced_parts_add`                  | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_add_a_step`           | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_add_files`            | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_captured_for_you`     | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_remove`               | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_step_remove`          | `tap`                  | —                                                                      |
| `feedback_bug_advanced_parts_what_did_you_do`      | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_advanced_dialog`   | `open`, `close`        | —                                                                      |
| `feedback_bug_advanced_reporter_cancel`            | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_choose_a_picture`  | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_clear_all_marks`   | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_close`             | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_comment_on_a_part` | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_discard`           | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_done`              | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_dont_ask`          | `toggle`               | `off`, `on`                                                            |
| `feedback_bug_advanced_reporter_file_choose`       | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_keep_editing`      | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_name`              | `change`               | —                                                                      |
| `feedback_bug_advanced_reporter_redo_ctrl_shift_z` | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_remove`            | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_send`              | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_this_stops_my`     | `toggle`               | `off`, `on`                                                            |
| `feedback_bug_advanced_reporter_tool`              | `change`               | `arrow`, `blur`, `crop`, `ellipse`, `highlight`, `pen`, `rect`, `text` |
| `feedback_bug_advanced_reporter_undo_ctrl_z`       | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_what_did_you_do`   | `tap`                  | —                                                                      |
| `feedback_bug_advanced_reporter_what_is_wrong`     | `tap`                  | —                                                                      |
| `feedback_bug_annotate_canvas_text_on_the_picture` | `tap`                  | —                                                                      |
| `feedback_bug_markup_blur`                         | `change`               | `blur`                                                                 |
| `feedback_bug_markup_cancel`                       | `tap`                  | —                                                                      |
| `feedback_bug_markup_draw`                         | `change`               | `draw`                                                                 |
| `feedback_bug_markup_undo`                         | `tap`                  | —                                                                      |
| `feedback_bug_markup_use_this_picture`             | `tap`                  | —                                                                      |
| `feedback_bug_report_add_it_back`                  | `tap`                  | —                                                                      |
| `feedback_bug_report_button_hide_the_report`       | `tap`                  | —                                                                      |
| `feedback_bug_report_button_report_a_problem`      | `tap`                  | —                                                                      |
| `feedback_bug_report_cancel`                       | `tap`                  | —                                                                      |
| `feedback_bug_report_choose_a_picture`             | `tap`                  | —                                                                      |
| `feedback_bug_report_clear`                        | `tap`                  | —                                                                      |
| `feedback_bug_report_discard`                      | `tap`                  | —                                                                      |
| `feedback_bug_report_done`                         | `tap`                  | —                                                                      |
| `feedback_bug_report_dont_ask`                     | `toggle`               | `off`, `on`                                                            |
| `feedback_bug_report_file_choose`                  | `tap`                  | —                                                                      |
| `feedback_bug_report_keep_editing`                 | `tap`                  | —                                                                      |
| `feedback_bug_report_leave_the_picture_out`        | `tap`                  | —                                                                      |
| `feedback_bug_report_mark_up_or_blur`              | `tap`                  | —                                                                      |
| `feedback_bug_report_open_advanced_reporter`       | `tap`                  | —                                                                      |
| `feedback_bug_report_report_a_problem`             | `tap`                  | —                                                                      |
| `feedback_bug_report_request_advanced_reporter`    | `tap`                  | —                                                                      |
| `feedback_bug_report_send`                         | `tap`                  | —                                                                      |
| `feedback_bug_report_send_report`                  | `submit`               | —                                                                      |
| `feedback_bug_report_shake_to_report`              | `toggle`               | `off`, `on`                                                            |
| `feedback_bug_report_sheet`                        | `tap`, `open`, `close` | —                                                                      |
| `feedback_bug_report_step`                         | `tap`                  | —                                                                      |
| `feedback_bug_report_this_stops_my_work`           | `toggle`               | `off`, `on`                                                            |
| `feedback_bug_report_what_did_you_do`              | `tap`                  | —                                                                      |
| `feedback_bug_report_your_reports`                 | `tap`                  | —                                                                      |
| `feedback_bug_voice_note_add_a_voice_note`         | `tap`                  | —                                                                      |
| `feedback_bug_voice_note_allow_microphone`         | `tap`                  | —                                                                      |
| `feedback_bug_voice_note_remove_the_voice_note`    | `tap`                  | —                                                                      |
| `feedback_bug_voice_note_stop`                     | `tap`                  | —                                                                      |
| `feedback_bug_voice_note_voice_player`             | `tap`                  | —                                                                      |
| `feedback_prompt_answer`                           | `tap`                  | —                                                                      |
| `feedback_prompt_face`                             | `tap`                  | —                                                                      |
| `feedback_prompt_not_now`                          | `tap`                  | —                                                                      |
| `feedback_prompt_send`                             | `submit`               | —                                                                      |
| `feedback_prompt_skip`                             | `tap`                  | —                                                                      |
| `feedback_prompt_what_would_make_it`               | `tap`                  | —                                                                      |
| `feedback_update_rating_update_face`               | `change`               | `great`, `not_good`, `okay`                                            |

### Home and dashboard

| Name                                              | Kind                   | Values                                                             |
| ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------ |
| `home_contact_connected_open`                     | `tap`                  | —                                                                  |
| `home_contact_not_connected_open`                 | `tap`                  | —                                                                  |
| `home_dashboard_body_all_calls`                   | `tap`                  | —                                                                  |
| `home_dashboard_body_all_reports`                 | `tap`                  | —                                                                  |
| `home_dashboard_body_attention`                   | `tap`                  | —                                                                  |
| `home_dashboard_body_insights_all_time`           | `tap`                  | —                                                                  |
| `home_dashboard_body_people`                      | `tap`                  | —                                                                  |
| `home_dashboard_body_team_coaching`               | `tap`                  | —                                                                  |
| `home_dashboard_body_text`                        | `tap`                  | —                                                                  |
| `home_dashboard_body_view_all_calls`              | `tap`                  | —                                                                  |
| `home_dashboard_visuals_day`                      | `tap`                  | —                                                                  |
| `home_dashboard_visuals_review`                   | `tap`                  | —                                                                  |
| `home_day_board_leads_open`                       | `tap`                  | —                                                                  |
| `home_day_board_tile`                             | `tap`                  | —                                                                  |
| `home_day_day_open`                               | `toggle`               | `off`, `on`                                                        |
| `home_day_next_month`                             | `tap`                  | —                                                                  |
| `home_day_pick_a_day_sheet`                       | `tap`, `open`, `close` | —                                                                  |
| `home_day_previous_month`                         | `tap`                  | —                                                                  |
| `home_day_today`                                  | `toggle`               | `off`, `on`                                                        |
| `home_day_what_changes`                           | `tap`                  | —                                                                  |
| `home_day_yesterday`                              | `toggle`               | `off`, `on`                                                        |
| `home_first_response_target_select`               | `change`               | `minutes_10`, `minutes_15`, `minutes_30`, `minutes_5`              |
| `home_first_run_leads_open`                       | `tap`                  | —                                                                  |
| `home_first_run_new_open`                         | `tap`                  | —                                                                  |
| `home_followup_lead_open`                         | `tap`                  | —                                                                  |
| `home_followup_row_gesture`                       | `swipe`, `long_press`  | `left`, `right`                                                    |
| `home_inbox_tab_select`                           | `change`               | `first`, `follow`, `priority`, `tasks`                             |
| `home_lead_activate`                              | `tap`                  | —                                                                  |
| `home_lead_call`                                  | `tap`                  | —                                                                  |
| `home_lead_nothing_here_right_now_sheet`          | `tap`, `open`, `close` | —                                                                  |
| `home_lead_open`                                  | `tap`                  | —                                                                  |
| `home_lead_see_all_in_leads`                      | `tap`                  | —                                                                  |
| `home_lead_strip_tile_open`                       | `tap`                  | —                                                                  |
| `home_me_desk_full_plan`                          | `tap`                  | —                                                                  |
| `home_me_desk_next_name`                          | `tap`                  | —                                                                  |
| `home_me_desk_open`                               | `tap`                  | —                                                                  |
| `home_me_desk_open_full_list`                     | `tap`                  | —                                                                  |
| `home_me_desk_open_lead`                          | `tap`                  | —                                                                  |
| `home_metric_pager_explained`                     | `tap`                  | —                                                                  |
| `home_metric_pager_link_open`                     | `tap`                  | —                                                                  |
| `home_metric_pager_sheet`                         | `tap`, `open`, `close` | —                                                                  |
| `home_metrics_page_select`                        | `change`               | `calls`, `cold`, `inbound`, `overview`, `speed`, `today`           |
| `home_metrics_page_swipe`                         | `swipe`                | `left`, `right`                                                    |
| `home_my_day_late`                                | `tap`                  | —                                                                  |
| `home_my_day_share_out_leads`                     | `tap`                  | —                                                                  |
| `home_my_past_day_see_another_day`                | `tap`                  | —                                                                  |
| `home_my_past_day_sheet`                          | `tap`, `open`, `close` | —                                                                  |
| `home_needs_you_action_row`                       | `tap`                  | —                                                                  |
| `home_needs_you_late_follow_ups`                  | `tap`                  | —                                                                  |
| `home_needs_you_link_open`                        | `tap`                  | —                                                                  |
| `home_needs_you_new_leads_with_no`                | `tap`                  | —                                                                  |
| `home_needs_you_waiting_for_a_first`              | `tap`                  | —                                                                  |
| `home_next_call_hold`                             | `long_press`           | —                                                                  |
| `home_next_call_retry`                            | `tap`                  | —                                                                  |
| `home_next_up_lead_open`                          | `tap`                  | —                                                                  |
| `home_nudges_resume_seller`                       | `tap`                  | —                                                                  |
| `home_outcome_tiles_organisation_open`            | `tap`                  | —                                                                  |
| `home_outcome_tiles_period`                       | `change`               | `days_1`, `days_30`, `days_7`                                      |
| `home_outcome_tiles_slider`                       | `tap`                  | —                                                                  |
| `home_outcomes_detail_open`                       | `tap`                  | —                                                                  |
| `home_outcomes_detail_sheet`                      | `tap`, `open`, `close` | —                                                                  |
| `home_owner_alerts_day_toggle`                    | `toggle`               | `fri`, `mon`, `sat`, `sun`, `thu`, `tue`, `wed`                    |
| `home_owner_alerts_see_today_s_summary`           | `tap`                  | —                                                                  |
| `home_owner_alerts_see_who_now`                   | `tap`                  | —                                                                  |
| `home_owner_alerts_test`                          | `tap`                  | —                                                                  |
| `home_owner_alerts_toggle`                        | `toggle`               | `off`, `on`                                                        |
| `home_page_pull_refresh`                          | `refresh`              | —                                                                  |
| `home_plan_card_open`                             | `tap`                  | —                                                                  |
| `home_queue_lead_open`                            | `tap`                  | —                                                                  |
| `home_queue_tab_select`                           | `change`               | `due`, `fresh`, `hot`, `overdue`, `priority`, `upcoming`, `visits` |
| `home_queue_task_open`                            | `tap`                  | —                                                                  |
| `home_recent_calls_link_open`                     | `tap`                  | —                                                                  |
| `home_recent_calls_retry`                         | `tap`                  | —                                                                  |
| `home_recently_called_call_start`                 | `tap`                  | —                                                                  |
| `home_recently_called_lead_open`                  | `tap`                  | —                                                                  |
| `home_recently_called_see_everyone_you_called`    | `tap`                  | —                                                                  |
| `home_revenue_bar_sheet`                          | `tap`, `open`, `close` | —                                                                  |
| `home_revenue_bar_what_it_takes`                  | `tap`                  | —                                                                  |
| `home_revenue_target_card_apply_to_all`           | `tap`                  | —                                                                  |
| `home_revenue_target_card_enter`                  | `tap`                  | —                                                                  |
| `home_revenue_target_card_monthly_revenue_target` | `tap`                  | —                                                                  |
| `home_revenue_target_card_save`                   | `tap`                  | —                                                                  |
| `home_revenue_target_card_save_settings`          | `toggle`               | `off`, `on`                                                        |
| `home_revenue_target_card_split_equally`          | `tap`                  | —                                                                  |
| `home_revenue_target_card_text`                   | `tap`                  | —                                                                  |
| `home_revenue_target_card_typical`                | `tap`                  | —                                                                  |
| `home_sales_skeleton_action_row`                  | `tap`                  | —                                                                  |
| `home_sales_way`                                  | `tap`                  | —                                                                  |
| `home_sales_way_tile`                             | `tap`                  | —                                                                  |
| `home_scope_row_back_to_today`                    | `tap`                  | —                                                                  |
| `home_scope_row_picking`                          | `tap`                  | —                                                                  |
| `home_scope_row_to_top`                           | `tap`                  | —                                                                  |
| `home_scope_select`                               | `change`               | `mine`, `team`                                                     |
| `home_seller_add_task`                            | `tap`                  | —                                                                  |
| `home_seller_close_this_reminder`                 | `tap`                  | —                                                                  |
| `home_seller_done`                                | `toggle`               | `off`, `on`                                                        |
| `home_seller_finish`                              | `tap`                  | —                                                                  |
| `home_seller_hand_over_lead`                      | `tap`                  | —                                                                  |
| `home_seller_held`                                | `tap`                  | —                                                                  |
| `home_seller_later`                               | `tap`                  | —                                                                  |
| `home_seller_lead_side`                           | `change`               | `cold`, `inbound`                                                  |
| `home_seller_leads_open`                          | `tap`                  | —                                                                  |
| `home_seller_next`                                | `tap`                  | —                                                                  |
| `home_seller_next_name`                           | `tap`                  | —                                                                  |
| `home_seller_open_lead`                           | `tap`                  | —                                                                  |
| `home_seller_open_leads`                          | `tap`                  | —                                                                  |
| `home_seller_see_all`                             | `tap`                  | —                                                                  |
| `home_seller_see_all_follow_ups`                  | `tap`                  | —                                                                  |
| `home_seller_see_all_tasks`                       | `tap`                  | —                                                                  |
| `home_seller_see_details`                         | `tap`                  | —                                                                  |
| `home_seller_side`                                | `change`               | `cold`, `inbound`                                                  |
| `home_seller_side_badge`                          | `tap`                  | —                                                                  |
| `home_seller_title`                               | `tap`                  | —                                                                  |
| `home_sellers_card_swipe`                         | `swipe`                | `left`, `right`                                                    |
| `home_setup_import_open`                          | `tap`                  | —                                                                  |
| `home_setup_organisation_create`                  | `tap`                  | —                                                                  |
| `home_setup_team_open`                            | `tap`                  | —                                                                  |
| `home_slides_go`                                  | `tap`                  | —                                                                  |
| `home_smart_change`                               | `toggle`               | `off`, `on`                                                        |
| `home_smart_click`                                | `tap`                  | —                                                                  |
| `home_smart_counter`                              | `tap`                  | —                                                                  |
| `home_smart_link_open`                            | `tap`                  | —                                                                  |
| `home_stuck_funnel_leads_open`                    | `tap`                  | —                                                                  |
| `home_stuck_funnel_pipeline`                      | `change`               | `custom`                                                           |
| `home_swipe_later_time`                           | `change`               | `evening`, `hour`, `morning`, `week`                               |
| `home_task_lead_open`                             | `tap`                  | —                                                                  |
| `home_task_open`                                  | `tap`                  | —                                                                  |
| `home_task_row_gesture`                           | `swipe`, `long_press`  | `left`, `right`                                                    |
| `home_tasks_retry`                                | `tap`                  | —                                                                  |
| `home_team_activity`                              | `tap`                  | —                                                                  |
| `home_team_activity_all`                          | `tap`                  | —                                                                  |
| `home_team_activity_call_recording`               | `tap`                  | —                                                                  |
| `home_team_activity_open_the_team`                | `tap`                  | —                                                                  |
| `home_team_activity_play_recording`               | `tap`                  | —                                                                  |
| `home_team_activity_sheet`                        | `tap`, `open`, `close` | —                                                                  |
| `home_team_activity_team`                         | `tap`                  | —                                                                  |
| `home_team_all_activity`                          | `tap`                  | —                                                                  |
| `home_team_all_alerts`                            | `tap`                  | —                                                                  |
| `home_team_all_calls`                             | `tap`                  | —                                                                  |
| `home_team_call`                                  | `tap`                  | —                                                                  |
| `home_team_card_select`                           | `change`               | `calls`, `cold`, `inbound`, `sellers`, `speed`, `today`            |
| `home_team_card_swipe`                            | `swipe`                | `left`, `right`                                                    |
| `home_team_controls`                              | `tap`                  | —                                                                  |
| `home_team_controls_activate`                     | `tap`                  | —                                                                  |
| `home_team_controls_add_a_break`                  | `tap`                  | —                                                                  |
| `home_team_controls_back_to_team_controls`        | `tap`                  | —                                                                  |
| `home_team_controls_pause`                        | `change`               | —                                                                  |
| `home_team_controls_pick_a_seller`                | `tap`                  | —                                                                  |
| `home_team_controls_picking`                      | `tap`                  | —                                                                  |
| `home_team_controls_set_a_first_call`             | `tap`                  | —                                                                  |
| `home_team_controls_sheet`                        | `tap`, `open`, `close` | —                                                                  |
| `home_team_controls_toggle`                       | `toggle`               | `off`, `on`                                                        |
| `home_team_controls_work_ends`                    | `tap`                  | —                                                                  |
| `home_team_controls_work_starts`                  | `tap`                  | —                                                                  |
| `home_team_details_link_open`                     | `tap`                  | —                                                                  |
| `home_team_details_plan_open`                     | `tap`                  | —                                                                  |
| `home_team_details_recents`                       | `tap`                  | —                                                                  |
| `home_team_details_team_call_trends`              | `tap`                  | —                                                                  |
| `home_team_details_team_today`                    | `tap`                  | —                                                                  |
| `home_team_details_time_on_calls`                 | `tap`                  | —                                                                  |
| `home_team_figure`                                | `tap`                  | —                                                                  |
| `home_team_floor_all_needs`                       | `tap`                  | —                                                                  |
| `home_team_floor_back_to_today`                   | `tap`                  | —                                                                  |
| `home_team_floor_calls_whose_outcome_the`         | `tap`                  | —                                                                  |
| `home_team_floor_close`                           | `tap`                  | —                                                                  |
| `home_team_floor_connected`                       | `tap`                  | —                                                                  |
| `home_team_floor_explain`                         | `tap`                  | —                                                                  |
| `home_team_floor_growth_open`                     | `tap`                  | —                                                                  |
| `home_team_floor_idle_open`                       | `tap`                  | —                                                                  |
| `home_team_floor_invite_a_seller`                 | `tap`                  | —                                                                  |
| `home_team_floor_leads`                           | `tap`                  | —                                                                  |
| `home_team_floor_link_open`                       | `tap`                  | —                                                                  |
| `home_team_floor_need`                            | `tap`                  | —                                                                  |
| `home_team_floor_next_seller`                     | `tap`                  | —                                                                  |
| `home_team_floor_previous_seller`                 | `tap`                  | —                                                                  |
| `home_team_floor_see_details`                     | `tap`                  | —                                                                  |
| `home_team_floor_side`                            | `change`               | `cold`, `inbound`                                                  |
| `home_team_floor_title_sheet`                     | `tap`, `open`, `close` | —                                                                  |
| `home_team_floor_unknown`                         | `tap`                  | —                                                                  |
| `home_team_floor_view_all_sellers`                | `tap`                  | —                                                                  |
| `home_team_growth_open`                           | `tap`                  | —                                                                  |
| `home_team_lead_open`                             | `tap`                  | —                                                                  |
| `home_team_leads_with_no_person`                  | `tap`                  | —                                                                  |
| `home_team_metric_explain`                        | `tap`                  | `calls`, `notyet`, `rate`, `sellers`, `worked`                     |
| `home_team_missed_calls`                          | `tap`                  | —                                                                  |
| `home_team_never_called`                          | `change`               | `first`                                                            |
| `home_team_numbers_tile_open`                     | `tap`                  | —                                                                  |
| `home_team_picking`                               | `tap`                  | —                                                                  |
| `home_team_pool_open`                             | `tap`                  | —                                                                  |
| `home_team_reports_ready`                         | `change`               | `reports`                                                          |
| `home_team_setup_next`                            | `tap`                  | —                                                                  |
| `home_team_skip_for_now`                          | `tap`                  | —                                                                  |
| `home_team_to_call_today`                         | `tap`                  | —                                                                  |
| `home_today_analyse_yourself_for`                 | `change`               | `month`, `today`, `week`                                           |
| `home_today_performance`                          | `tap`                  | —                                                                  |
| `home_today_recent`                               | `change`               | `activity`, `calls`                                                |
| `home_today_retry`                                | `tap`                  | —                                                                  |
| `home_today_see_all`                              | `tap`                  | —                                                                  |
| `home_today_tile`                                 | `tap`                  | —                                                                  |
| `home_v2_add_your_first_lead`                     | `tap`                  | —                                                                  |
| `home_v2_all_calls`                               | `tap`                  | —                                                                  |
| `home_v2_done`                                    | `tap`                  | —                                                                  |
| `home_v2_leads_open`                              | `tap`                  | —                                                                  |
| `home_v2_my_work`                                 | `tap`                  | —                                                                  |
| `home_v2_pick_up_where_you`                       | `tap`                  | —                                                                  |
| `home_v2_sample`                                  | `tap`                  | —                                                                  |
| `home_visit_metrics_visit_reporting_period`       | `change`               | `days_30`, `days_7`, `last_month`, `this_month`                    |
| `home_work_hours_break_end`                       | `tap`                  | —                                                                  |
| `home_work_hours_break_remove`                    | `tap`                  | —                                                                  |
| `home_work_hours_break_start`                     | `tap`                  | —                                                                  |
| `home_work_hours_day_toggle`                      | `toggle`               | `fri`, `mon`, `sat`, `sun`, `thu`, `tue`, `wed`                    |
| `home_work_hours_save`                            | `tap`                  | —                                                                  |
| `home_work_queue_call`                            | `tap`                  | —                                                                  |
| `home_work_queue_open_leads`                      | `tap`                  | —                                                                  |
| `home_work_queue_refresh`                         | `tap`                  | —                                                                  |

### Organisation

| Name                                               | Kind                                | Values                                                                   |
| -------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| `org_analytics_activate`                           | `toggle`                            | `off`, `on`                                                              |
| `org_analytics_activity_more_retry`                | `tap`                               | —                                                                        |
| `org_analytics_activity_retry`                     | `tap`                               | —                                                                        |
| `org_analytics_all`                                | `tap`                               | —                                                                        |
| `org_analytics_export_the_period_as`               | `tap`                               | —                                                                        |
| `org_analytics_leads_open`                         | `tap`                               | —                                                                        |
| `org_analytics_list`                               | `tap`                               | —                                                                        |
| `org_analytics_open_leads`                         | `tap`                               | —                                                                        |
| `org_analytics_organisation_open`                  | `tap`                               | —                                                                        |
| `org_analytics_show_more`                          | `more`                              | —                                                                        |
| `org_analytics_try_again_sheet`                    | `tap`, `open`, `close`              | —                                                                        |
| `org_api_key_create_cancel`                        | `tap`                               | —                                                                        |
| `org_api_key_revoke_dialog`                        | `tap`, `open`, `close`              | —                                                                        |
| `org_api_key_secret_dialog`                        | `tap`, `open`, `close`              | —                                                                        |
| `org_app_register_cancel`                          | `tap`                               | —                                                                        |
| `org_capture_recording_fix_sheet`                  | `tap`, `open`, `close`              | —                                                                        |
| `org_capture_setup_activate`                       | `tap`                               | —                                                                        |
| `org_capture_setup_helping`                        | `tap`                               | —                                                                        |
| `org_capture_setup_organisation_open`              | `tap`                               | —                                                                        |
| `org_capture_setup_set_up_my_phone`                | `tap`                               | —                                                                        |
| `org_capture_setup_set_up_phone`                   | `tap`                               | —                                                                        |
| `org_capture_setup_steps_sheet`                    | `tap`, `open`, `close`              | —                                                                        |
| `org_capture_setup_try_again`                      | `tap`                               | —                                                                        |
| `org_capture_setup_turn_on_call_logging`           | `tap`                               | —                                                                        |
| `org_capture_team_setup_sheet`                     | `tap`, `open`, `close`              | —                                                                        |
| `org_company_details_add_logo`                     | `tap`                               | —                                                                        |
| `org_company_details_cancel`                       | `tap`                               | —                                                                        |
| `org_company_details_enter`                        | `tap`                               | —                                                                        |
| `org_company_details_message`                      | `tap`                               | —                                                                        |
| `org_company_details_pick`                         | `tap`                               | —                                                                        |
| `org_company_details_retry_save`                   | `submit`                            | —                                                                        |
| `org_company_details_save_logo`                    | `tap`                               | —                                                                        |
| `org_company_details_sheet`                        | `tap`, `open`, `close`              | —                                                                        |
| `org_company_details_try_again`                    | `tap`                               | —                                                                        |
| `org_company_logo_cancel`                          | `tap`                               | —                                                                        |
| `org_company_logo_choose_a_logo_image`             | `tap`                               | —                                                                        |
| `org_company_logo_pick`                            | `tap`                               | —                                                                        |
| `org_company_logo_save`                            | `tap`                               | —                                                                        |
| `org_family_activate`                              | `toggle`                            | `off`, `on`                                                              |
| `org_handover_disable_cancel`                      | `tap`                               | —                                                                        |
| `org_handover_disable_confirm`                     | `tap`                               | —                                                                        |
| `org_handover_disable_open`                        | `tap`                               | —                                                                        |
| `org_handover_edit_cancel`                         | `tap`                               | —                                                                        |
| `org_handover_editor_open`                         | `tap`                               | —                                                                        |
| `org_handover_url_enter`                           | `tap`                               | —                                                                        |
| `org_hub_tab`                                      | `tap`                               | —                                                                        |
| `org_integrations_add_webhook`                     | `submit`                            | —                                                                        |
| `org_integrations_confidential`                    | `toggle`                            | `off`, `on`                                                              |
| `org_integrations_copy`                            | `tap`                               | —                                                                        |
| `org_integrations_create_key`                      | `tap`                               | —                                                                        |
| `org_integrations_disconnect`                      | `tap`                               | —                                                                        |
| `org_integrations_events`                          | `toggle`                            | `off`, `on`                                                              |
| `org_integrations_expires`                         | `tap`, `change`, `open`, `close`    | `30`, `90`, `365`, `never`                                               |
| `org_integrations_facts_for_quotes`                | `tap`, `change`, `open`, `close`    | `custom`                                                                 |
| `org_integrations_for_example_our_crm`             | `tap`                               | —                                                                        |
| `org_integrations_i_have_saved_it`                 | `tap`                               | —                                                                        |
| `org_integrations_keep_it`                         | `tap`                               | —                                                                        |
| `org_integrations_my_app_uses_the`                 | `tap`                               | —                                                                        |
| `org_integrations_name`                            | `tap`                               | —                                                                        |
| `org_integrations_new_api_key_dialog`              | `tap`, `open`, `close`              | —                                                                        |
| `org_integrations_new_key`                         | `tap`                               | —                                                                        |
| `org_integrations_new_secret`                      | `tap`                               | —                                                                        |
| `org_integrations_parts`                           | `toggle`                            | `off`, `on`                                                              |
| `org_integrations_questions`                       | `tap`                               | —                                                                        |
| `org_integrations_register`                        | `tap`                               | —                                                                        |
| `org_integrations_register_your_own_app`           | `tap`                               | —                                                                        |
| `org_integrations_register_your_own_app_dialog`    | `tap`, `open`, `close`              | —                                                                        |
| `org_integrations_remove`                          | `tap`                               | —                                                                        |
| `org_integrations_revoke`                          | `tap`                               | —                                                                        |
| `org_integrations_revoke_key`                      | `tap`                               | —                                                                        |
| `org_integrations_save`                            | `tap`                               | —                                                                        |
| `org_integrations_scopes`                          | `toggle`                            | `off`, `on`                                                              |
| `org_integrations_send_again`                      | `tap`                               | —                                                                        |
| `org_integrations_service_key`                     | `tap`                               | —                                                                        |
| `org_integrations_test`                            | `tap`                               | —                                                                        |
| `org_integrations_try_again_open`                  | `tap`                               | —                                                                        |
| `org_integrations_turn_off_the_hand_dialog`        | `tap`, `open`, `close`              | —                                                                        |
| `org_integrations_turn_off_the_webhook_dialog`     | `tap`, `open`, `close`              | —                                                                        |
| `org_integrations_uris`                            | `tap`                               | —                                                                        |
| `org_invite_menu_open`                             | `tap`                               | —                                                                        |
| `org_invites_empty_open`                           | `tap`                               | —                                                                        |
| `org_invites_go_to_dashboard_open`                 | `tap`                               | —                                                                        |
| `org_invites_join`                                 | `tap`                               | —                                                                        |
| `org_invites_sign_in_open`                         | `tap`                               | —                                                                        |
| `org_leave_state_retry`                            | `tap`                               | —                                                                        |
| `org_main_retry`                                   | `tap`                               | —                                                                        |
| `org_main_tab_select`                              | `change`                            | `company`, `integrations`, `members`, `overview`                         |
| `org_member_menu_action`                           | `tap`                               | —                                                                        |
| `org_member_menu_open`                             | `tap`                               | —                                                                        |
| `org_members_retry`                                | `tap`                               | —                                                                        |
| `org_message_limits_increase`                      | `tap`                               | —                                                                        |
| `org_message_limits_mode_select`                   | `change`                            | `block`, `show`, `warn`                                                  |
| `org_message_limits_reduce`                        | `tap`                               | —                                                                        |
| `org_meta_disconnect_confirm`                      | `tap`                               | —                                                                        |
| `org_meta_disconnect_open`                         | `tap`                               | —                                                                        |
| `org_meta_form_pick`                               | `toggle`                            | `off`, `on`                                                              |
| `org_meta_forms_save`                              | `tap`                               | —                                                                        |
| `org_meta_old_leads_cancel`                        | `tap`                               | —                                                                        |
| `org_meta_routing_cancel`                          | `tap`                               | —                                                                        |
| `org_meta_routing_save`                            | `tap`                               | —                                                                        |
| `org_organisation_add_domain`                      | `tap`                               | —                                                                        |
| `org_organisation_all`                             | `tap`                               | —                                                                        |
| `org_organisation_analyse_a_call`                  | `tap`                               | —                                                                        |
| `org_organisation_auto_join`                       | `toggle`                            | `off`, `on`                                                              |
| `org_organisation_call`                            | `tap`                               | —                                                                        |
| `org_organisation_calls_open`                      | `tap`                               | —                                                                        |
| `org_organisation_cancel`                          | `tap`                               | —                                                                        |
| `org_organisation_clear_search`                    | `tap`                               | —                                                                        |
| `org_organisation_confirm_member_change_sheet`     | `tap`, `open`, `close`              | —                                                                        |
| `org_organisation_create_an_organisation`          | `tap`                               | —                                                                        |
| `org_organisation_danger`                          | `tap`                               | —                                                                        |
| `org_organisation_domain_to_add`                   | `tap`                               | —                                                                        |
| `org_organisation_domains`                         | `tap`                               | —                                                                        |
| `org_organisation_edit_your_profile`               | `tap`                               | —                                                                        |
| `org_organisation_email_to_invite`                 | `tap`                               | —                                                                        |
| `org_organisation_helping`                         | `tap`                               | —                                                                        |
| `org_organisation_invite`                          | `submit`                            | —                                                                        |
| `org_organisation_invite_people`                   | `tap`                               | —                                                                        |
| `org_organisation_invite_people_sheet`             | `tap`, `open`, `close`              | —                                                                        |
| `org_organisation_invites_open`                    | `tap`                               | —                                                                        |
| `org_organisation_member`                          | `tap`                               | —                                                                        |
| `org_organisation_organisation_name`               | `tap`                               | —                                                                        |
| `org_organisation_plan_open`                       | `tap`                               | —                                                                        |
| `org_organisation_role_for_the_new`                | `tap`, `change`, `open`, `close`    | `admin`, `manager`, `member`, `owner`, `rep`, `seller`                   |
| `org_organisation_save`                            | `tap`                               | —                                                                        |
| `org_organisation_search`                          | `tap`, `searched`, `search_cleared` | —                                                                        |
| `org_organisation_sheet`                           | `tap`, `open`, `close`              | —                                                                        |
| `org_organisation_show_only_people_with`           | `tap`                               | —                                                                        |
| `org_organisation_sign_in`                         | `tap`                               | —                                                                        |
| `org_organisation_test`                            | `tap`                               | —                                                                        |
| `org_organisation_who_can_do_what`                 | `tap`                               | —                                                                        |
| `org_organisation_who_can_do_what_sheet`           | `tap`, `open`, `close`              | —                                                                        |
| `org_overview_retry`                               | `tap`                               | —                                                                        |
| `org_people_person_back_to_organisation_open`      | `tap`                               | —                                                                        |
| `org_people_person_back_to_team`                   | `tap`                               | —                                                                        |
| `org_people_person_capture_fix`                    | `tap`                               | —                                                                        |
| `org_people_person_change_role`                    | `tap`                               | —                                                                        |
| `org_people_person_link_open`                      | `tap`                               | —                                                                        |
| `org_people_person_open_organisation_open`         | `tap`                               | —                                                                        |
| `org_people_person_panels_all`                     | `tap`                               | —                                                                        |
| `org_people_person_panels_call`                    | `tap`                               | —                                                                        |
| `org_people_person_panels_call_coaching`           | `tap`                               | —                                                                        |
| `org_people_person_panels_calls_open`              | `tap`                               | —                                                                        |
| `org_people_person_panels_cancel`                  | `tap`                               | —                                                                        |
| `org_people_person_panels_clear_search`            | `tap`                               | —                                                                        |
| `org_people_person_panels_link_open`               | `tap`                               | —                                                                        |
| `org_people_person_panels_open_coaching`           | `tap`                               | —                                                                        |
| `org_people_person_panels_open_report`             | `tap`                               | —                                                                        |
| `org_people_person_panels_rename`                  | `tap`                               | —                                                                        |
| `org_people_person_panels_save_display_name`       | `tap`                               | —                                                                        |
| `org_people_person_panels_search`                  | `tap`, `searched`, `search_cleared` | —                                                                        |
| `org_people_person_panels_try_again`               | `tap`                               | —                                                                        |
| `org_people_person_report_toggle`                  | `tap`                               | —                                                                        |
| `org_people_person_request`                        | `tap`                               | —                                                                        |
| `org_people_person_see_everyone_open`              | `tap`                               | —                                                                        |
| `org_people_person_settings_open`                  | `tap`                               | —                                                                        |
| `org_people_person_settings_sheet`                 | `tap`, `open`, `close`              | —                                                                        |
| `org_people_person_sign_in_open`                   | `tap`                               | —                                                                        |
| `org_people_person_try_again`                      | `tap`                               | —                                                                        |
| `org_people_person_work_more`                      | `more`                              | —                                                                        |
| `org_people_person_work_open_leads`                | `tap`                               | —                                                                        |
| `org_people_person_work_try_again`                 | `tap`                               | —                                                                        |
| `org_people_seller_profile_all_leads`              | `tap`                               | —                                                                        |
| `org_people_seller_profile_available`              | `toggle`                            | `off`, `on`                                                              |
| `org_people_seller_profile_change`                 | `tap`                               | —                                                                        |
| `org_people_seller_profile_choose`                 | `toggle`                            | `off`, `on`                                                              |
| `org_people_seller_profile_chosen`                 | `change`                            | —                                                                        |
| `org_people_seller_profile_cities_or_regions`      | `tap`                               | —                                                                        |
| `org_people_seller_profile_hindi_marathi_english`  | `tap`                               | —                                                                        |
| `org_people_seller_profile_show_more`              | `more`                              | —                                                                        |
| `org_people_seller_profile_show_open_leads`        | `tap`                               | —                                                                        |
| `org_people_seller_profile_tab`                    | `change`                            | `leads`, `overview`, `settings`                                          |
| `org_people_seller_profile_what_they_sell_as`      | `tap`                               | —                                                                        |
| `org_person_remove_open`                           | `tap`                               | —                                                                        |
| `org_person_rename_enter`                          | `tap`                               | —                                                                        |
| `org_person_rename_open`                           | `tap`                               | —                                                                        |
| `org_person_role_apply`                            | `tap`                               | —                                                                        |
| `org_person_role_open`                             | `tap`                               | —                                                                        |
| `org_person_role_select`                           | `toggle`                            | `off`, `on`                                                              |
| `org_pulse_connect`                                | `tap`                               | —                                                                        |
| `org_pulse_end`                                    | `tap`                               | —                                                                        |
| `org_pulse_invite`                                 | `tap`                               | —                                                                        |
| `org_pulse_sync`                                   | `tap`                               | —                                                                        |
| `org_pulse_try_again_open`                         | `tap`                               | —                                                                        |
| `org_pulse_unlink`                                 | `tap`                               | —                                                                        |
| `org_receipt_activity_try_again`                   | `tap`                               | —                                                                        |
| `org_review_pulse_consent_allow_fictional_link`    | `submit`                            | —                                                                        |
| `org_review_pulse_consent_cancel`                  | `tap`                               | —                                                                        |
| `org_seats_buy_seats`                              | `tap`                               | —                                                                        |
| `org_seats_try_again`                              | `tap`                               | —                                                                        |
| `org_seller_ai_save`                               | `tap`                               | —                                                                        |
| `org_seller_leads_open`                            | `change`                            | `leads`                                                                  |
| `org_seller_rules_save`                            | `tap`                               | —                                                                        |
| `org_setup_campaigns`                              | `tap`                               | —                                                                        |
| `org_setup_campaigns_ended`                        | `tap`                               | —                                                                        |
| `org_setup_campaigns_picker`                       | `tap`, `change`, `open`, `close`    | `ended`, `live`, `paused`                                                |
| `org_setup_check_microphone`                       | `tap`                               | —                                                                        |
| `org_setup_lead_split_option_0`                    | `tap`                               | —                                                                        |
| `org_setup_lead_split_show_all`                    | `tap`                               | —                                                                        |
| `org_setup_lead_split_try_again`                   | `tap`                               | —                                                                        |
| `org_setup_lead_stages`                            | `tap`                               | —                                                                        |
| `org_setup_lead_stages_back`                       | `tap`                               | —                                                                        |
| `org_setup_message_limits_enter`                   | `tap`                               | —                                                                        |
| `org_setup_message_limits_try_again`               | `tap`                               | —                                                                        |
| `org_setup_message_senders_add_a_message_sender`   | `tap`, `open`, `close`              | —                                                                        |
| `org_setup_message_senders_add_a_sender`           | `tap`                               | —                                                                        |
| `org_setup_message_senders_an_automation`          | `change`                            | `automation`, `person_tool`                                              |
| `org_setup_message_senders_api_key`                | `change`                            | `custom`                                                                 |
| `org_setup_message_senders_channels`               | `toggle`                            | `email`, `sms`, `whatsapp`                                               |
| `org_setup_message_senders_details`                | `tap`                               | —                                                                        |
| `org_setup_message_senders_follow_up_engine`       | `tap`                               | —                                                                        |
| `org_setup_message_senders_hold_the_send`          | `change`                            | `hold`                                                                   |
| `org_setup_message_senders_log_and_advise`         | `change`                            | `advise`                                                                 |
| `org_setup_message_senders_pick_a_person`          | `change`                            | `custom`                                                                 |
| `org_setup_message_senders_try_again`              | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_add_pages`                | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_bring`                    | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_bring_in_older_leads`     | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_change`                   | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_confirm_dialog`           | `open`, `close`                     | —                                                                        |
| `org_setup_meta_accounts_connect_another_facebook` | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_days`                     | `change`                            | —                                                                        |
| `org_setup_meta_accounts_disconnect_facebook`      | `tap`, `open`, `close`              | —                                                                        |
| `org_setup_meta_accounts_keep`                     | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_mode`                     | `change`                            | —                                                                        |
| `org_setup_meta_accounts_other_pages_from_this`    | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_person`                   | `change`                            | —                                                                        |
| `org_setup_meta_accounts_removed_pages`            | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_run`                      | `tap`                               | —                                                                        |
| `org_setup_meta_accounts_undo`                     | `tap`                               | —                                                                        |
| `org_setup_microphone_access`                      | `tap`                               | —                                                                        |
| `org_setup_rules_editing`                          | `tap`                               | —                                                                        |
| `org_setup_rules_expand`                           | `tap`                               | —                                                                        |
| `org_setup_rules_try_loading_rules_again`          | `tap`                               | —                                                                        |
| `org_setup_rules_undo`                             | `tap`                               | —                                                                        |
| `org_setup_rules_wait_five_minutes_less`           | `tap`                               | —                                                                        |
| `org_setup_rules_wait_five_minutes_more`           | `tap`                               | —                                                                        |
| `org_setup_rules_wait_in_minutes`                  | `tap`                               | —                                                                        |
| `org_setup_sources_connect_facebook`               | `tap`                               | —                                                                        |
| `org_setup_sources_other_lead_sources`             | `tap`                               | —                                                                        |
| `org_setup_sources_refresh_facebook_pages`         | `tap`                               | —                                                                        |
| `org_setup_sources_try_again`                      | `tap`                               | —                                                                        |
| `org_setup_stage_editor_add`                       | `tap`                               | —                                                                        |
| `org_setup_stage_editor_add_stage`                 | `tap`                               | —                                                                        |
| `org_setup_stage_editor_auto`                      | `toggle`                            | `off`, `on`                                                              |
| `org_setup_stage_editor_cold`                      | `tap`                               | —                                                                        |
| `org_setup_stage_editor_cold_leads`                | `toggle`                            | `off`, `on`                                                              |
| `org_setup_stage_editor_custom`                    | `change`                            | `follow_up`, `interested`, `junk`, `lost`, `new`, `not_connected`, `won` |
| `org_setup_stage_editor_discard`                   | `tap`                               | —                                                                        |
| `org_setup_stage_editor_edit`                      | `toggle`                            | `off`, `on`                                                              |
| `org_setup_stage_editor_grip`                      | `tap`                               | —                                                                        |
| `org_setup_stage_editor_inbound_leads`             | `toggle`                            | `off`, `on`                                                              |
| `org_setup_stage_editor_move_down`                 | `tap`                               | —                                                                        |
| `org_setup_stage_editor_move_up`                   | `tap`                               | —                                                                        |
| `org_setup_stage_editor_new_stage_name`            | `tap`                               | —                                                                        |
| `org_setup_stage_editor_new_stage_sheet`           | `tap`, `open`, `close`              | —                                                                        |
| `org_setup_stage_editor_preview_what_sellers_see`  | `tap`                               | —                                                                        |
| `org_setup_stage_editor_remove_stage`              | `tap`                               | —                                                                        |
| `org_setup_stage_editor_remove_to`                 | `tap`                               | —                                                                        |
| `org_setup_stage_editor_renaming`                  | `tap`                               | —                                                                        |
| `org_setup_stage_editor_save`                      | `tap`                               | —                                                                        |
| `org_setup_stage_editor_sheet`                     | `tap`, `open`, `close`              | —                                                                        |
| `org_setup_stage_editor_stage_name`                | `tap`                               | —                                                                        |
| `org_setup_stage_editor_swatch`                    | `toggle`                            | `off`, `on`                                                              |
| `org_setup_stage_editor_use_recommended_sheet`     | `tap`, `open`, `close`              | —                                                                        |
| `org_setup_stages_ad_platforms`                    | `tap`                               | —                                                                        |
| `org_setup_stages_stage_list`                      | `tap`, `change`, `open`, `close`    | `custom`                                                                 |
| `org_setup_stages_try_loading_stages_again`        | `tap`                               | —                                                                        |
| `org_setup_work_hours_clear`                       | `tap`                               | —                                                                        |
| `org_setup_work_hours_enter`                       | `toggle`, `tap`                     | `off`, `on`                                                              |
| `org_setup_work_hours_set_work_hours`              | `tap`                               | —                                                                        |
| `org_stage_editor_kind_select`                     | `change`                            | `follow_up`, `interested`, `junk`, `lost`, `new`, `not_connected`, `won` |
| `org_stages_colour_open`                           | `tap`                               | —                                                                        |
| `org_stages_custom_open`                           | `tap`                               | —                                                                        |
| `org_stages_menu_open`                             | `tap`                               | —                                                                        |
| `org_stages_recommended_apply`                     | `tap`                               | —                                                                        |
| `org_stages_recommended_open`                      | `tap`                               | —                                                                        |
| `org_team_patterns_section_all_skills`             | `tap`                               | —                                                                        |
| `org_team_patterns_section_link_open`              | `tap`                               | —                                                                        |
| `org_team_patterns_section_try_again`              | `tap`                               | —                                                                        |
| `org_webhook_disable_cancel`                       | `tap`                               | —                                                                        |
| `org_webhook_disable_confirm`                      | `tap`                               | —                                                                        |
| `org_webhook_disable_open`                         | `tap`                               | —                                                                        |
| `org_webhook_edit_cancel`                          | `tap`                               | —                                                                        |
| `org_webhook_editor_open`                          | `tap`                               | —                                                                        |
| `org_webhook_url_enter`                            | `tap`                               | —                                                                        |
| `org_work_hours_day_toggle`                        | `toggle`                            | `fri`, `mon`, `sat`, `sun`, `thu`, `tue`, `wed`                          |

### Organisation insights

| Name                                        | Kind                                | Values                                                                             |
| ------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `org_insights_back_to_organisation_open`    | `tap`                               | —                                                                                  |
| `org_insights_call_open`                    | `tap`                               | —                                                                                  |
| `org_insights_call_title`                   | `tap`                               | —                                                                                  |
| `org_insights_charts_bar`                   | `tap`                               | —                                                                                  |
| `org_insights_charts_earlier`               | `tap`                               | —                                                                                  |
| `org_insights_charts_later`                 | `tap`                               | —                                                                                  |
| `org_insights_charts_name`                  | `tap`                               | —                                                                                  |
| `org_insights_charts_next`                  | `tap`                               | —                                                                                  |
| `org_insights_charts_previous`              | `tap`                               | —                                                                                  |
| `org_insights_charts_won`                   | `tap`                               | —                                                                                  |
| `org_insights_clear`                        | `tap`                               | —                                                                                  |
| `org_insights_clear_search`                 | `tap`                               | —                                                                                  |
| `org_insights_every_skill_person_by`        | `tap`                               | —                                                                                  |
| `org_insights_filter`                       | `tap`                               | —                                                                                  |
| `org_insights_group_by`                     | `change`                            | `people`, `teams`                                                                  |
| `org_insights_language`                     | `tap`, `change`, `open`, `close`    | `all`, `en`, `hi`, `hinglish`, `mr`                                                |
| `org_insights_more`                         | `more`                              | —                                                                                  |
| `org_insights_mover_open`                   | `tap`                               | —                                                                                  |
| `org_insights_open_profile`                 | `tap`                               | —                                                                                  |
| `org_insights_outcome`                      | `tap`, `change`, `open`, `close`    | `all`, `booked`, `deferred`, `disqualified`, `follow_up`, `lost`, `unclear`, `won` |
| `org_insights_outcomes_calls`               | `tap`                               | —                                                                                  |
| `org_insights_outcomes_view_matching_calls` | `tap`                               | —                                                                                  |
| `org_insights_period`                       | `change`                            | `all`, `days_30`, `days_90`, `year_1`                                              |
| `org_insights_person`                       | `tap`, `change`, `open`, `close`    | `all`, `custom`                                                                    |
| `org_insights_person_open`                  | `tap`                               | —                                                                                  |
| `org_insights_search`                       | `tap`, `searched`, `search_cleared` | —                                                                                  |
| `org_insights_share_bucket_open`            | `tap`                               | —                                                                                  |
| `org_insights_show_all_calls_open`          | `tap`                               | —                                                                                  |
| `org_insights_show_more`                    | `tap`, `more`                       | —                                                                                  |
| `org_insights_sign_in_open`                 | `tap`                               | —                                                                                  |
| `org_insights_skeleton_try_again`           | `tap`                               | —                                                                                  |
| `org_insights_skill_select`                 | `tap`                               | —                                                                                  |
| `org_insights_team`                         | `tap`, `change`, `open`, `close`    | `all`, `custom`                                                                    |
| `org_insights_team_open`                    | `tap`                               | —                                                                                  |
| `org_insights_view`                         | `change`                            | `calls`, `overview`, `people`                                                      |

### Other web surfaces

| Name                                              | Kind            | Values      |
| ------------------------------------------------- | --------------- | ----------- |
| `app_session_purchase_try_again`                  | `tap`           | —           |
| `connect_main_allow`                              | `tap`           | —           |
| `connect_main_cancel`                             | `tap`           | —           |
| `connect_main_open_my_organisation`               | `tap`           | —           |
| `connect_main_open_sales_x_ray`                   | `tap`           | —           |
| `connect_person_consent_allow`                    | `tap`           | —           |
| `connect_person_consent_cancel`                   | `tap`           | —           |
| `connect_reflex_back_to_sales_x`                  | `tap`           | —           |
| `connect_reflex_try_again_open`                   | `tap`           | —           |
| `consent_renewal_main_accept`                     | `submit`        | —           |
| `consent_renewal_main_checked`                    | `toggle`        | `off`, `on` |
| `consent_renewal_main_privacy_notice`             | `tap`           | —           |
| `consent_renewal_main_section_dialog`             | `open`, `close` | —           |
| `consent_renewal_main_terms`                      | `tap`           | —           |
| `sales_xray_fixture_preview_main_all_states`      | `tap`           | —           |
| `sales_xray_fixture_preview_main_next_state`      | `tap`           | —           |
| `sales_xray_fixture_preview_main_previous_state`  | `tap`           | —           |
| `sales_xray_fixture_preview_main_review_controls` | `tap`           | —           |
| `sales_xray_fixture_preview_selected_all_states`  | `tap`           | —           |
| `sales_xray_fixture_preview_selected_option_1`    | `change`        | `single`    |
| `sales_xray_fixture_preview_selected_option_3`    | `change`        | `multiple`  |
| `setup_autostart_skip`                            | `tap`           | —           |
| `setup_battery_skip`                              | `tap`           | —           |
| `setup_complete_later`                            | `tap`           | —           |
| `setup_consent_continue`                          | `tap`           | —           |
| `setup_consent_decline`                           | `tap`           | —           |
| `setup_phone_continue`                            | `tap`           | —           |
| `setup_recordings_continue`                       | `tap`           | —           |
| `setup_uploads_later`                             | `tap`           | —           |
| `source_waveform_clip_listen_button_click`        | `toggle`        | `off`, `on` |

### Outreach

| Name                           | Kind     | Values                                    |
| ------------------------------ | -------- | ----------------------------------------- |
| `outreach_empty_clear`         | `tap`    | —                                         |
| `outreach_empty_month`         | `tap`    | —                                         |
| `outreach_empty_open_leads`    | `tap`    | —                                         |
| `outreach_figure_reached`      | `toggle` | `off`, `on`                               |
| `outreach_filter_channel`      | `change` | `all`, `call`, `email`, `sms`, `whatsapp` |
| `outreach_filter_no_reply`     | `toggle` | `off`, `on`                               |
| `outreach_filter_replied`      | `toggle` | `off`, `on`                               |
| `outreach_filter_sender`       | `change` | `all`                                     |
| `outreach_lead_card_no_reply`  | `tap`    | —                                         |
| `outreach_lead_card_open_lead` | `tap`    | —                                         |
| `outreach_main_load_more`      | `more`   | —                                         |
| `outreach_main_past_a_limit`   | `toggle` | `off`, `on`                               |
| `outreach_main_try_again`      | `tap`    | —                                         |
| `outreach_message_row_message` | `tap`    | —                                         |
| `outreach_view_by_lead`        | `toggle` | `off`, `on`                               |
| `outreach_view_by_message`     | `toggle` | `off`, `on`                               |

### Performance

| Name                                       | Kind                             | Values                                                                         |
| ------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------ |
| `performance_growth_visual_seller`         | `tap`                            | —                                                                              |
| `performance_growth_visual_tile`           | `tap`                            | —                                                                              |
| `performance_main_performance_for`         | `change`                         | `days_1`, `days_7`, `month`                                                    |
| `performance_main_try_again`               | `tap`                            | —                                                                              |
| `performance_seller_card_expand`           | `tap`                            | —                                                                              |
| `performance_seller_card_more_numbers`     | `tap`                            | —                                                                              |
| `performance_seller_day_today_sheet`       | `tap`, `open`, `close`           | —                                                                              |
| `performance_seller_table_export`          | `tap`                            | —                                                                              |
| `performance_seller_table_open`            | `tap`                            | —                                                                              |
| `performance_seller_table_seller`          | `tap`                            | —                                                                              |
| `performance_seller_table_sort_sellers_by` | `tap`, `change`, `open`, `close` | `connected`, `follow_ups`, `gap`, `name`, `talk`, `tried`, `unrecorded`, `won` |
| `performance_seller_table_title`           | `tap`                            | —                                                                              |

### Plans and billing

| Name                                            | Kind                   | Values                                                                                     |
| ----------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `billing_main_analyse_a_call`                   | `tap`                  | —                                                                                          |
| `billing_main_cancel_renewal`                   | `tap`                  | —                                                                                          |
| `billing_main_choose_a_plan`                    | `tap`                  | —                                                                                          |
| `billing_main_danger`                           | `tap`                  | —                                                                                          |
| `billing_main_invoice`                          | `tap`                  | —                                                                                          |
| `billing_main_keep_renewal`                     | `tap`                  | —                                                                                          |
| `billing_main_plans_open`                       | `tap`                  | —                                                                                          |
| `billing_main_receipt`                          | `tap`                  | —                                                                                          |
| `billing_main_refresh_status`                   | `tap`                  | —                                                                                          |
| `billing_main_view_all_plans`                   | `tap`                  | —                                                                                          |
| `billing_refund_request_a_refund_sheet`         | `tap`, `open`, `close` | —                                                                                          |
| `billing_refund_request_error`                  | `tap`                  | —                                                                                          |
| `billing_refund_request_keep_it`                | `tap`                  | —                                                                                          |
| `billing_refund_request_reason`                 | `tap`                  | —                                                                                          |
| `billing_refund_request_submit`                 | `tap`                  | —                                                                                          |
| `plans_catalogue_plan_select`                   | `change`               | `dedicated`, `enterprise`, `growth`, `organisation`, `personal`, `solo`, `starter`, `team` |
| `plans_checkout_drawer_backdrop`                | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_buyer_name`              | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_cancel`                  | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_checkout_summary_dialog` | `open`, `close`        | —                                                                                          |
| `plans_checkout_drawer_close_checkout`          | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_enter_a_15_character`    | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_pay`                     | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_refund_policy`           | `tap`                  | —                                                                                          |
| `plans_checkout_drawer_terms_of_service`        | `tap`                  | —                                                                                          |
| `plans_main_billing_open`                       | `tap`                  | —                                                                                          |
| `plans_main_choose_plan`                        | `tap`                  | —                                                                                          |
| `plans_main_go_to_dashboard`                    | `tap`                  | —                                                                                          |
| `plans_main_monthly`                            | `change`               | `monthly`                                                                                  |
| `plans_main_start_an_analysis`                  | `tap`                  | —                                                                                          |
| `plans_main_talk_to_us`                         | `tap`                  | —                                                                                          |
| `plans_main_yearly`                             | `change`               | `yearly`                                                                                   |
| `plans_on_web_see_your_minutes`                 | `tap`                  | —                                                                                          |
| `plans_order_return_analyse_a_call`             | `tap`                  | —                                                                                          |
| `plans_order_return_back_to_plans`              | `tap`                  | —                                                                                          |
| `plans_order_return_check`                      | `tap`                  | —                                                                                          |
| `plans_order_return_check_again`                | `tap`                  | —                                                                                          |
| `plans_order_return_go_to_plans`                | `tap`                  | —                                                                                          |
| `plans_order_return_link_open`                  | `tap`                  | —                                                                                          |
| `plans_order_return_see_your_plan`              | `tap`                  | —                                                                                          |
| `plans_order_return_sign_in`                    | `tap`                  | —                                                                                          |
| `plans_purchase_shell_back_to_sales_x`          | `tap`                  | —                                                                                          |
| `plans_purchase_shell_billing_receipts`         | `tap`                  | —                                                                                          |
| `plans_purchase_shell_close`                    | `tap`                  | —                                                                                          |
| `plans_seats_adjust`                            | `tap`                  | `decrease`, `increase`                                                                     |

### Policies and help

| Name                                   | Kind  | Values |
| -------------------------------------- | ----- | ------ |
| `policy_content_email_open`            | `tap` | —      |
| `policy_content_link_open`             | `tap` | —      |
| `policy_content_option_91_86685_15406` | `tap` | —      |
| `policy_content_option_91_91562_81682` | `tap` | —      |
| `policy_content_sales_x_ray`           | `tap` | —      |
| `policy_footer_link_open`              | `tap` | —      |

### Prospect details

| Name                                           | Kind     | Values |
| ---------------------------------------------- | -------- | ------ |
| `prospect_company_information_confirm_company` | `tap`    | —      |
| `prospect_company_information_profile`         | `tap`    | —      |
| `prospect_information_analysis_open`           | `tap`    | —      |
| `prospect_information_brief_source`            | `tap`    | —      |
| `prospect_information_confirm_prospect`        | `tap`    | —      |
| `prospect_information_expand`                  | `tap`    | —      |
| `prospect_information_previously_recorded`     | `tap`    | —      |
| `prospect_link_analysis_open`                  | `tap`    | —      |
| `prospect_link_confirm_prospect`               | `tap`    | —      |
| `prospect_link_look_for_more_matches`          | `tap`    | —      |
| `prospect_link_matching_stated_details`        | `tap`    | —      |
| `prospect_link_name`                           | `tap`    | —      |
| `prospect_link_open_prospect_history`          | `tap`    | —      |
| `prospect_link_reload`                         | `tap`    | —      |
| `prospect_link_same_as`                        | `tap`    | —      |
| `prospect_link_save_as_new_prospect`           | `submit` | —      |
| `prospect_report_facts_expand`                 | `tap`    | —      |
| `prospect_report_facts_open_prospect_s`        | `tap`    | —      |
| `prospect_report_facts_open_source_call`       | `tap`    | —      |

### Prospects

| Name                                               | Kind                                | Values           |
| -------------------------------------------------- | ----------------------------------- | ---------------- |
| `prospects_access_state_sign_in`                   | `tap`                               | —                |
| `prospects_access_state_try_again`                 | `tap`                               | —                |
| `prospects_company_back_to_prospects`              | `tap`                               | —                |
| `prospects_company_list_company_open`              | `tap`                               | —                |
| `prospects_company_try_again`                      | `tap`                               | —                |
| `prospects_filter_all_stages`                      | `change`                            | `all`            |
| `prospects_filter_missing_stage`                   | `toggle`                            | `all`, `missing` |
| `prospects_list_clear_search`                      | `tap`                               | —                |
| `prospects_list_detected`                          | `tap`                               | —                |
| `prospects_list_handle_load_more`                  | `more`                              | —                |
| `prospects_list_open_my_calls`                     | `tap`                               | —                |
| `prospects_list_search`                            | `tap`, `searched`, `search_cleared` | —                |
| `prospects_list_try_again`                         | `tap`                               | —                |
| `prospects_prospect_detail_back_to_prospects`      | `tap`                               | —                |
| `prospects_prospect_detail_handle_load_more_calls` | `more`                              | —                |
| `prospects_prospect_detail_open_report`            | `tap`                               | —                |
| `prospects_prospect_detail_opportunity_history`    | `tap`                               | —                |
| `prospects_prospect_detail_try_again`              | `tap`                               | —                |
| `prospects_prospect_detail_view_call`              | `tap`                               | —                |

### Reports

| Name                    | Kind     | Values                          |
| ----------------------- | -------- | ------------------------------- |
| `reports_hub_kind`      | `change` | `all`, `calls`, `leads`, `team` |
| `reports_hub_link_open` | `tap`    | —                               |

### Review

| Name                                            | Kind                                | Values                                                                                                                       |
| ----------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `review_alerts_card_not_now`                    | `tap`                               | —                                                                                                                            |
| `review_alerts_card_turn_on`                    | `tap`                               | —                                                                                                                            |
| `review_badge_review`                           | `tap`                               | —                                                                                                                            |
| `review_blind_flow_back`                        | `tap`                               | —                                                                                                                            |
| `review_blind_flow_back_to_the_review`          | `tap`                               | —                                                                                                                            |
| `review_blind_flow_cancel`                      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_change_speed`                | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_blind_flow_compare`                     | `tap`                               | —                                                                                                                            |
| `review_blind_flow_moment`                      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_next`                        | `tap`                               | —                                                                                                                            |
| `review_blind_flow_next_call`                   | `tap`                               | —                                                                                                                            |
| `review_blind_flow_play`                        | `tap`                               | —                                                                                                                            |
| `review_blind_flow_player`                      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_rate`                        | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_blind_flow_reload`                      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_remove`                      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_save_moment`                 | `submit`                            | —                                                                                                                            |
| `review_blind_flow_start_rating`                | `tap`                               | —                                                                                                                            |
| `review_blind_flow_time_in_the_call`            | `tap`                               | —                                                                                                                            |
| `review_blind_flow_transcript`                  | `tap`                               | —                                                                                                                            |
| `review_blind_flow_update`                      | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_blind_flow_went_well`                   | `change`                            | `praise`                                                                                                                     |
| `review_blind_flow_what_each_rating_means`      | `tap`                               | —                                                                                                                            |
| `review_blind_flow_what_happened_at_this`       | `tap`                               | —                                                                                                                            |
| `review_blind_flow_which_skill_optional`        | `tap`, `change`, `open`, `close`    | `d01`, `d02`, `d03`, `d04`, `d05`, `d06`, `d07`, `d08`, `d09`, `d10`, `d11`, `d12`, `d13`, `d14`, `d15`, `d16`, `d17`, `d18` |
| `review_blind_flow_would_correct`               | `change`                            | `criticism`                                                                                                                  |
| `review_call_reason_toggle`                     | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_call_skip_confirm`                      | `tap`                               | —                                                                                                                            |
| `review_call_skip_open`                         | `tap`                               | —                                                                                                                            |
| `review_call_status_select`                     | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_design__link_open`                      | `tap`                               | —                                                                                                                            |
| `review_design_button_activate`                 | `tap`                               | —                                                                                                                            |
| `review_design_button_anchor`                   | `tap`                               | —                                                                                                                            |
| `review_design_card_anchor`                     | `tap`                               | —                                                                                                                            |
| `review_design_icon_button_activate`            | `tap`                               | —                                                                                                                            |
| `review_design_icon_button_anchor`              | `tap`                               | —                                                                                                                            |
| `review_design_list_row_anchor`                 | `tap`                               | —                                                                                                                            |
| `review_design_list_row_click`                  | `tap`                               | —                                                                                                                            |
| `review_design_tabs_tab`                        | `tap`, `change`                     | —                                                                                                                            |
| `review_figures_review`                         | `tap`                               | —                                                                                                                            |
| `review_flow_a_short_note_optional`             | `tap`                               | —                                                                                                                            |
| `review_flow_about_this_call`                   | `tap`                               | —                                                                                                                            |
| `review_flow_back`                              | `tap`                               | —                                                                                                                            |
| `review_flow_back_to_the_queue`                 | `tap`                               | —                                                                                                                            |
| `review_flow_back_to_the_review`                | `tap`                               | —                                                                                                                            |
| `review_flow_cancel`                            | `tap`                               | —                                                                                                                            |
| `review_flow_choose`                            | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_flow_expand`                            | `tap`                               | —                                                                                                                            |
| `review_flow_five_points_higher`                | `tap`                               | —                                                                                                                            |
| `review_flow_five_points_lower`                 | `tap`                               | —                                                                                                                            |
| `review_flow_next`                              | `tap`                               | —                                                                                                                            |
| `review_flow_next_call`                         | `tap`                               | —                                                                                                                            |
| `review_flow_pause_the_recording`               | `tap`                               | —                                                                                                                            |
| `review_flow_play`                              | `tap`                               | —                                                                                                                            |
| `review_flow_try_again`                         | `tap`                               | —                                                                                                                            |
| `review_home_figures`                           | `tap`                               | —                                                                                                                            |
| `review_home_link_open`                         | `tap`                               | —                                                                                                                            |
| `review_home_start_reviewing`                   | `tap`                               | —                                                                                                                            |
| `review_home_try_again`                         | `tap`                               | —                                                                                                                            |
| `review_main_backdrop_dialog`                   | `open`, `close`                     | —                                                                                                                            |
| `review_main_close`                             | `tap`                               | —                                                                                                                            |
| `review_main_next`                              | `tap`                               | —                                                                                                                            |
| `review_main_previous`                          | `tap`                               | —                                                                                                                            |
| `review_provider_main_accept_quote_and_queue`   | `tap`                               | —                                                                                                                            |
| `review_provider_main_prepare_exact_quote`      | `tap`                               | —                                                                                                                            |
| `review_provider_main_privacy_accepted`         | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_report_flow_a_short_note_optional`      | `tap`                               | —                                                                                                                            |
| `review_report_flow_about_this_call`            | `tap`                               | —                                                                                                                            |
| `review_report_flow_back`                       | `tap`                               | —                                                                                                                            |
| `review_report_flow_back_to_the_review`         | `tap`                               | —                                                                                                                            |
| `review_report_flow_cancel`                     | `tap`                               | —                                                                                                                            |
| `review_report_flow_change_speed`               | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_report_flow_choose`                     | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_report_flow_draft`                      | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_report_flow_jump`                       | `toggle`                            | `off`, `on`                                                                                                                  |
| `review_report_flow_next`                       | `tap`                               | —                                                                                                                            |
| `review_report_flow_next_call`                  | `tap`                               | —                                                                                                                            |
| `review_report_flow_play`                       | `tap`                               | —                                                                                                                            |
| `review_report_flow_player`                     | `tap`                               | —                                                                                                                            |
| `review_report_flow_save`                       | `tap`                               | —                                                                                                                            |
| `review_report_flow_what_it_should_say`         | `tap`                               | —                                                                                                                            |
| `review_report_skip_confirm`                    | `tap`                               | —                                                                                                                            |
| `review_report_skip_open`                       | `tap`                               | —                                                                                                                            |
| `standalone_studio_main_choose_workspace`       | `tap`                               | —                                                                                                                            |
| `standalone_studio_main_sign_in`                | `tap`                               | —                                                                                                                            |
| `standalone_studio_main_try_again`              | `tap`                               | —                                                                                                                            |
| `workbench_channel_graph_inspect_exact_points`  | `tap`                               | —                                                                                                                            |
| `workbench_main_clear_local_session_data`       | `tap`                               | —                                                                                                                            |
| `workbench_main_navigate`                       | `tap`                               | —                                                                                                                            |
| `workbench_main_open_checkpoint`                | `tap`                               | —                                                                                                                            |
| `workbench_main_open_local_checkpoint_json`     | `tap`                               | —                                                                                                                            |
| `workbench_main_retry_service`                  | `tap`                               | —                                                                                                                            |
| `workbench_main_run`                            | `tap`                               | —                                                                                                                            |
| `workbench_main_sales_xray_home`                | `tap`                               | —                                                                                                                            |
| `workbench_main_skip_to_conversation`           | `tap`                               | —                                                                                                                            |
| `workbench_main_theme`                          | `tap`                               | —                                                                                                                            |
| `workbench_review_download_json`                | `tap`                               | —                                                                                                                            |
| `workbench_review_exact_measurement_point`      | `tap`, `change`, `open`, `close`    | —                                                                                                                            |
| `workbench_review_lane`                         | `change`                            | `measurements`                                                                                                               |
| `workbench_review_measurement_series`           | `tap`, `change`, `open`, `close`    | —                                                                                                                            |
| `workbench_review_prepare_local_proposal`       | `tap`                               | —                                                                                                                            |
| `workbench_review_review_note`                  | `tap`                               | —                                                                                                                            |
| `workbench_review_sales_context`                | `change`                            | `contextual`                                                                                                                 |
| `workbench_review_source_evidence`              | `tap`, `change`, `open`, `close`    | —                                                                                                                            |
| `workbench_run_workspace_add_a_review_note`     | `tap`                               | —                                                                                                                            |
| `workbench_run_workspace_choose_matching_local` | `tap`                               | —                                                                                                                            |
| `workbench_run_workspace_explore_review_lanes`  | `tap`                               | —                                                                                                                            |
| `workbench_run_workspace_filter_speaker`        | `tap`, `change`, `open`, `close`    | `all`                                                                                                                        |
| `workbench_run_workspace_inspect_provenance`    | `tap`                               | —                                                                                                                            |
| `workbench_run_workspace_search`                | `tap`, `searched`, `search_cleared` | —                                                                                                                            |
| `workbench_run_workspace_seek`                  | `toggle`, `tap`                     | `off`, `on`                                                                                                                  |
| `workbench_run_workspace_verified_local_source` | `tap`                               | —                                                                                                                            |

### Review fixtures

| Name                                               | Kind                             | Values                                                                                                                       |
| -------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `review_add_lead_add_a_lead`                       | `tap`                            | —                                                                                                                            |
| `review_billing_journey_fixture_recording`         | `toggle`                         | `off`, `on`                                                                                                                  |
| `review_billing_journey_open`                      | `tap`                            | —                                                                                                                            |
| `review_coaching_coaching_level`                   | `change`                         | `call`, `me`, `team`                                                                                                         |
| `review_coaching_data`                             | `change`                         | `review`, `sandbox`                                                                                                          |
| `review_coaching_guide_back`                       | `tap`                            | —                                                                                                                            |
| `review_cold_calling_activate`                     | `tap`                            | —                                                                                                                            |
| `review_cold_calling_call_priya`                   | `tap`                            | —                                                                                                                            |
| `review_cold_calling_open`                         | `tap`                            | —                                                                                                                            |
| `review_fixtures_all_frames`                       | `tap`                            | —                                                                                                                            |
| `review_fixtures_frames_hide_the_frame_controls`   | `tap`                            | —                                                                                                                            |
| `review_fixtures_frames_show_the_frame_controls`   | `tap`                            | —                                                                                                                            |
| `review_frames_next`                               | `tap`                            | —                                                                                                                            |
| `review_frames_previous`                           | `tap`                            | —                                                                                                                            |
| `review_frames_thumbnail_open`                     | `tap`                            | —                                                                                                                            |
| `review_insights_fixture`                          | `change`                         | `denied`, `empty`, `sandbox`, `team`                                                                                         |
| `review_kit_analyse_a_call_open`                   | `tap`                            | —                                                                                                                            |
| `review_kit_back`                                  | `tap`                            | —                                                                                                                            |
| `review_kit_enter`                                 | `tap`                            | —                                                                                                                            |
| `review_kit_export`                                | `tap`                            | —                                                                                                                            |
| `review_kit_needs_attention_open`                  | `tap`                            | —                                                                                                                            |
| `review_kit_new_analysis`                          | `tap`                            | —                                                                                                                            |
| `review_kit_open_calls_open`                       | `tap`                            | —                                                                                                                            |
| `review_kit_sections`                              | `change`                         | `company`, `members`, `overview`                                                                                             |
| `review_kit_whose_calls`                           | `change`                         | `mine`, `team`                                                                                                               |
| `review_list_tools_mode`                           | `tap`                            | —                                                                                                                            |
| `review_plans_fixture_manage_billing`              | `tap`                            | —                                                                                                                            |
| `review_plans_fixture_report`                      | `tap`                            | —                                                                                                                            |
| `review_plans_fixture_simulate_a_failed_payment`   | `tap`                            | —                                                                                                                            |
| `review_plans_fixture_start_again`                 | `tap`                            | —                                                                                                                            |
| `review_plans_screens_purchase_billing`            | `tap`                            | —                                                                                                                            |
| `review_prospects_companies_show_unavailable`      | `tap`                            | —                                                                                                                            |
| `review_prospects_library_checking_access`         | `tap`                            | —                                                                                                                            |
| `review_prospects_library_preview_list`            | `tap`                            | —                                                                                                                            |
| `review_prospects_library_preview_profile`         | `tap`                            | —                                                                                                                            |
| `review_prospects_library_signed_out`              | `tap`                            | —                                                                                                                            |
| `review_prospects_library_workspace_unavailable`   | `tap`                            | —                                                                                                                            |
| `review_report_pillars_native_v8_report`           | `tap`                            | —                                                                                                                            |
| `review_report_pillars_older_report`               | `tap`                            | —                                                                                                                            |
| `review_report_pillars_revised_report`             | `tap`                            | —                                                                                                                            |
| `review_report_pillars_simulate_analysis`          | `tap`                            | —                                                                                                                            |
| `review_report_visuals_coaching_for_this_call`     | `tap`                            | —                                                                                                                            |
| `review_report_visuals_p6_open`                    | `tap`                            | —                                                                                                                            |
| `review_sign_in_back_to_sign_in`                   | `tap`                            | —                                                                                                                            |
| `review_sign_in_continue_as_asha_example`          | `tap`                            | —                                                                                                                            |
| `review_sign_in_screen`                            | `tap`, `change`, `open`, `close` | `code`, `password`, `provider`, `setup`, `setup_business`, `setup_first`, `setup_join`, `setup_name`, `setup_team`, `signin` |
| `review_sign_in_start_again`                       | `tap`                            | —                                                                                                                            |
| `review_whatsapp_dispatch_review_refresh_controls` | `tap`                            | —                                                                                                                            |

### Settings

| Name                                             | Kind                                | Values                                                                                                              |
| ------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `settings_ai_app_disconnect_confirm`             | `tap`                               | —                                                                                                                   |
| `settings_ai_app_disconnect_open`                | `tap`                               | —                                                                                                                   |
| `settings_ai_apps_connect_an_ai_app`             | `tap`                               | —                                                                                                                   |
| `settings_ai_apps_dialog`                        | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_ai_apps_keep_it`                       | `tap`                               | —                                                                                                                   |
| `settings_ai_apps_see_plans`                     | `tap`                               | —                                                                                                                   |
| `settings_ai_apps_which_app`                     | `change`                            | `chatgpt`, `claude`, `other`                                                                                        |
| `settings_ai_changes_undo`                       | `tap`                               | —                                                                                                                   |
| `settings_analysis_auto_toggle`                  | `tap`, `toggle`, `open`, `close`    | `off`, `on`                                                                                                         |
| `settings_analysis_time_plan_open`               | `tap`                               | —                                                                                                                   |
| `settings_api_uploads_turn_on`                   | `tap`                               | —                                                                                                                   |
| `settings_apps_blocker_open`                     | `tap`                               | —                                                                                                                   |
| `settings_apps_connect`                          | `tap`                               | `ai_replies`, `google_ads`, `instagram`, `lead_stages`, `messenger`, `meta_leads`, `phone_calls`, `webhook_sources` |
| `settings_apps_help_open`                        | `tap`                               | —                                                                                                                   |
| `settings_assistant_setup_assistant`             | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_assistant_setup_back`                  | `tap`                               | —                                                                                                                   |
| `settings_assistant_setup_download_sx_py`        | `tap`                               | —                                                                                                                   |
| `settings_assistant_setup_expand`                | `tap`                               | —                                                                                                                   |
| `settings_assistant_setup_next`                  | `tap`                               | —                                                                                                                   |
| `settings_assistant_setup_step`                  | `tap`                               | —                                                                                                                   |
| `settings_auto_analysis_asking`                  | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_auto_analysis_not_now`                 | `tap`                               | —                                                                                                                   |
| `settings_auto_analysis_sheet`                   | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_auto_analysis_turn_on`                 | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_allow_upload_notices`     | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_choose_recordings_folder` | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_go_through_call_capture`  | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_open_profile`             | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_save`                     | `tap`                               | —                                                                                                                   |
| `settings_auto_capture_upload_network`           | `tap`, `change`, `open`, `close`    | `any`, `wifi`                                                                                                       |
| `settings_build_copy`                            | `long_press`                        | —                                                                                                                   |
| `settings_call_turn_uploads_off`                 | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_act`                      | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_change`                   | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_find_older_calls`         | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_get_the_android_app`      | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_open_lead`                | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_retry`                    | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_try_all_again`            | `tap`                               | —                                                                                                                   |
| `settings_call_uploads_upload_a_call`            | `tap`                               | —                                                                                                                   |
| `settings_calling_mobile_save`                   | `submit`                            | —                                                                                                                   |
| `settings_calling_preferences_save`              | `submit`                            | —                                                                                                                   |
| `settings_character_choice`                      | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_character_keep_my_photo`               | `tap`                               | —                                                                                                                   |
| `settings_character_later`                       | `tap`                               | —                                                                                                                   |
| `settings_character_save`                        | `tap`                               | —                                                                                                                   |
| `settings_character_sheet`                       | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_company_calling_on`                    | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_company_calling_option_020_4000_0000`  | `tap`                               | —                                                                                                                   |
| `settings_company_calling_option_98765_43210`    | `tap`                               | —                                                                                                                   |
| `settings_company_calling_sources`               | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_company_calling_who_asked_within`      | `change`                            | `days_14`, `days_30`, `days_7`                                                                                      |
| `settings_company_number_business`               | `tap`                               | —                                                                                                                   |
| `settings_company_number_calling`                | `tap`                               | —                                                                                                                   |
| `settings_company_number_have`                   | `tap`                               | —                                                                                                                   |
| `settings_company_number_mobile`                 | `tap`                               | —                                                                                                                   |
| `settings_company_number_new`                    | `tap`                               | —                                                                                                                   |
| `settings_company_number_open`                   | `tap`                               | —                                                                                                                   |
| `settings_company_number_paper_add`              | `tap`                               | —                                                                                                                   |
| `settings_company_number_paper_change`           | `tap`                               | —                                                                                                                   |
| `settings_company_number_paper_file`             | `tap`                               | —                                                                                                                   |
| `settings_company_number_paper_type`             | `change`                            | `custom`                                                                                                            |
| `settings_company_number_retry`                  | `tap`                               | —                                                                                                                   |
| `settings_company_number_start`                  | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_activate`               | `submit`                            | —                                                                                                                   |
| `settings_connected_apps_agreed`                 | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_connected_apps_choose`                 | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_connected_apps_choose_a_page`          | `tap`, `change`, `open`, `close`    | `custom`                                                                                                            |
| `settings_connected_apps_disconnect`             | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_email_open`             | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_form_id`                | `tap`, `change`, `open`, `close`    | `custom`                                                                                                            |
| `settings_connected_apps_hi_what_does_the`       | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_hide_the_result`        | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_how_to_fix`             | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_link_open`              | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_manage`                 | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_open`                   | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_option_91_98765_43210`  | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_reconnect`              | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_security_open`          | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_send_from`              | `tap`, `change`, `open`, `close`    | `custom`                                                                                                            |
| `settings_connected_apps_sheet`                  | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_connected_apps_show_all_apps`          | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_test`                   | `tap`                               | —                                                                                                                   |
| `settings_connected_apps_try_again`              | `tap`                               | —                                                                                                                   |
| `settings_connection_notice_try_again`           | `tap`                               | —                                                                                                                   |
| `settings_delete_again`                          | `tap`                               | —                                                                                                                   |
| `settings_delete_company_back`                   | `tap`                               | —                                                                                                                   |
| `settings_delete_company_check`                  | `tap`                               | —                                                                                                                   |
| `settings_delete_company_delete`                 | `tap`                               | —                                                                                                                   |
| `settings_delete_company_open`                   | `tap`                               | —                                                                                                                   |
| `settings_delete_company_plan`                   | `tap`                               | —                                                                                                                   |
| `settings_delete_company_sign_out`               | `tap`                               | —                                                                                                                   |
| `settings_delete_company_typed`                  | `tap`                               | —                                                                                                                   |
| `settings_dev_card_expand`                       | `tap`                               | —                                                                                                                   |
| `settings_dev_card_open`                         | `tap`                               | —                                                                                                                   |
| `settings_developers_copied`                     | `tap`                               | —                                                                                                                   |
| `settings_developers_read_the_docs`              | `tap`                               | —                                                                                                                   |
| `settings_duplicates_all_settings`               | `tap`                               | —                                                                                                                   |
| `settings_duplicates_keep`                       | `tap`                               | —                                                                                                                   |
| `settings_duplicates_lead_open`                  | `tap`                               | —                                                                                                                   |
| `settings_duplicates_look_again`                 | `tap`                               | —                                                                                                                   |
| `settings_duplicates_merge`                      | `tap`                               | —                                                                                                                   |
| `settings_duplicates_pair`                       | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_duplicates_pair_open`                  | `tap`                               | —                                                                                                                   |
| `settings_duplicates_seller`                     | `change`                            | `custom`                                                                                                            |
| `settings_duplicates_take_back`                  | `tap`                               | —                                                                                                                   |
| `settings_duplicates_two_people`                 | `tap`                               | —                                                                                                                   |
| `settings_email_audience_search`                 | `tap`, `searched`, `search_cleared` | —                                                                                                                   |
| `settings_email_lead_cancel_queued_email`        | `tap`                               | —                                                                                                                   |
| `settings_email_lead_check_sent_folder`          | `tap`                               | —                                                                                                                   |
| `settings_email_lead_email_in_sales_x`           | `tap`                               | —                                                                                                                   |
| `settings_email_lead_email_settings`             | `tap`                               | —                                                                                                                   |
| `settings_email_lead_enter`                      | `tap`                               | —                                                                                                                   |
| `settings_email_lead_evidence`                   | `tap`                               | —                                                                                                                   |
| `settings_email_lead_mailbox`                    | `change`                            | `custom`                                                                                                            |
| `settings_email_lead_older_email`                | `tap`                               | —                                                                                                                   |
| `settings_email_lead_preview`                    | `tap`                               | —                                                                                                                   |
| `settings_email_lead_queue_email`                | `submit`                            | —                                                                                                                   |
| `settings_email_lead_read_message`               | `tap`                               | —                                                                                                                   |
| `settings_email_lead_record_request_to_stop`     | `tap`                               | —                                                                                                                   |
| `settings_email_lead_refresh_status`             | `tap`                               | —                                                                                                                   |
| `settings_email_lead_save_email_agreement`       | `submit`                            | —                                                                                                                   |
| `settings_email_lead_subject`                    | `tap`                               | —                                                                                                                   |
| `settings_email_lead_write_your_own_email`       | `change`                            | `manual`, `custom`                                                                                                  |
| `settings_email_main_archive`                    | `tap`                               | —                                                                                                                   |
| `settings_email_main_being_set_up`               | `tap`                               | —                                                                                                                   |
| `settings_email_main_campaign_name`              | `tap`                               | —                                                                                                                   |
| `settings_email_main_check_replies`              | `tap`                               | —                                                                                                                   |
| `settings_email_main_choose_a_template`          | `change`                            | `custom`                                                                                                            |
| `settings_email_main_choose_a_version_then`      | `change`                            | —                                                                                                                   |
| `settings_email_main_chosen`                     | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_email_main_connect_a_mailbox_first`    | `change`                            | `custom`                                                                                                            |
| `settings_email_main_disconnect`                 | `tap`                               | —                                                                                                                   |
| `settings_email_main_earlier_versions`           | `tap`                               | —                                                                                                                   |
| `settings_email_main_edit_restore`               | `tap`                               | —                                                                                                                   |
| `settings_email_main_end_campaign`               | `tap`                               | —                                                                                                                   |
| `settings_email_main_enter`                      | `tap`                               | —                                                                                                                   |
| `settings_email_main_find`                       | `tap`                               | —                                                                                                                   |
| `settings_email_main_name`                       | `tap`                               | —                                                                                                                   |
| `settings_email_main_new_template`               | `tap`                               | —                                                                                                                   |
| `settings_email_main_older_recipients`           | `tap`                               | —                                                                                                                   |
| `settings_email_main_recipient_log`              | `tap`                               | —                                                                                                                   |
| `settings_email_main_save_template`              | `submit`                            | —                                                                                                                   |
| `settings_email_main_selected_leads`             | `change`                            | `bulk`, `welcome`                                                                                                   |
| `settings_email_main_start_welcome_rule`         | `submit`                            | —                                                                                                                   |
| `settings_email_main_subject`                    | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_connect`             | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_disconnect`          | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_disconnect_google`   | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_drive_folder`        | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_keep_it`             | `tap`                               | —                                                                                                                   |
| `settings_google_files_card_open_the_sheet`      | `tap`                               | —                                                                                                                   |
| `settings_hub_edit_profile`                      | `tap`                               | —                                                                                                                   |
| `settings_hub_go`                                | `tap`                               | —                                                                                                                   |
| `settings_hub_link_open`                         | `tap`                               | —                                                                                                                   |
| `settings_hub_settings_open`                     | `tap`                               | —                                                                                                                   |
| `settings_hub_sign_out`                          | `tap`                               | —                                                                                                                   |
| `settings_meta_setup_allow_sales_xray_in`        | `tap`                               | —                                                                                                                   |
| `settings_meta_setup_check_now`                  | `tap`                               | —                                                                                                                   |
| `settings_meta_setup_connect`                    | `tap`                               | —                                                                                                                   |
| `settings_meta_setup_open_leads_setup_sources`   | `tap`                               | —                                                                                                                   |
| `settings_meta_setup_settings_open`              | `tap`                               | —                                                                                                                   |
| `settings_notice_advance_select`                 | `change`                            | `minutes_0`, `minutes_15`, `minutes_60`                                                                             |
| `settings_notification_prefs_test`               | `tap`                               | —                                                                                                                   |
| `settings_notification_prefs_toggle`             | `toggle`                            | `off`, `on`                                                                                                         |
| `settings_phone_fix`                             | `tap`                               | —                                                                                                                   |
| `settings_phone_set_up_this_phone`               | `tap`                               | —                                                                                                                   |
| `settings_phone_vibration`                       | `tap`, `toggle`, `open`, `close`    | `off`, `on`                                                                                                         |
| `settings_plan_overview_add`                     | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_add_minutes`             | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_cancel_renewal`          | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_invoice`                 | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_invoices`                | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_invoices_sheet`          | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_plan_overview_keep_renewal`            | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_minutes_by_person`       | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_minutes_by_person_sheet` | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_plan_overview_plans_open`              | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_receipt`                 | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_seats`                   | `tap`                               | —                                                                                                                   |
| `settings_plan_overview_seats_sheet`             | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_plan_overview_yes_stop_renewal`        | `tap`                               | —                                                                                                                   |
| `settings_privacy_personal_usage`                | `tap`, `toggle`, `open`, `close`    | `off`, `on`                                                                                                         |
| `settings_privacy_read_the_privacy_policy`       | `tap`                               | —                                                                                                                   |
| `settings_privacy_what_is_recorded_and`          | `tap`                               | —                                                                                                                   |
| `settings_privacy_workspace_usage`               | `tap`, `toggle`, `open`, `close`    | `off`, `on`                                                                                                         |
| `settings_profile_details_add_photo`             | `tap`                               | —                                                                                                                   |
| `settings_profile_details_avatar`                | `tap`                               | —                                                                                                                   |
| `settings_profile_details_choose_a_photo`        | `tap`                               | —                                                                                                                   |
| `settings_profile_details_choose_your_face`      | `tap`                               | —                                                                                                                   |
| `settings_profile_details_edit_name_and_phone`   | `tap`                               | —                                                                                                                   |
| `settings_profile_details_finish_profile`        | `tap`                               | —                                                                                                                   |
| `settings_profile_details_for_example_priya_s`   | `tap`                               | —                                                                                                                   |
| `settings_profile_details_google_logins`         | `tap`                               | —                                                                                                                   |
| `settings_profile_details_next`                  | `tap`                               | —                                                                                                                   |
| `settings_profile_details_remove`                | `tap`                               | —                                                                                                                   |
| `settings_profile_details_save`                  | `submit`                            | —                                                                                                                   |
| `settings_profile_details_team`                  | `tap`                               | —                                                                                                                   |
| `settings_profile_details_title`                 | `tap`                               | —                                                                                                                   |
| `settings_sections_download`                     | `tap`                               | —                                                                                                                   |
| `settings_sections_file`                         | `tap`                               | —                                                                                                                   |
| `settings_sections_note`                         | `tap`                               | —                                                                                                                   |
| `settings_sections_refresh_app_data`             | `tap`                               | —                                                                                                                   |
| `settings_selling_note`                          | `tap`                               | —                                                                                                                   |
| `settings_shell_all_settings`                    | `tap`                               | —                                                                                                                   |
| `settings_shell_back`                            | `tap`                               | —                                                                                                                   |
| `settings_shell_settings_open`                   | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_add`                     | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_add_email`               | `submit`                            | —                                                                                                                   |
| `settings_signin_emails_cancel`                  | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_code`                    | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_email`                   | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_remove`                  | `tap`                               | —                                                                                                                   |
| `settings_signin_emails_send_code`               | `submit`, `tap`                     | —                                                                                                                   |
| `settings_signin_methods_connect`                | `tap`                               | —                                                                                                                   |
| `settings_signin_methods_remove`                 | `tap`                               | —                                                                                                                   |
| `settings_signin_methods_try_again`              | `tap`                               | —                                                                                                                   |
| `settings_snippet_copy`                          | `tap`                               | —                                                                                                                   |
| `settings_sounds_open`                           | `change`                            | —                                                                                                                   |
| `settings_sounds_picker`                         | `tap`, `change`, `open`, `close`    | —                                                                                                                   |
| `settings_sounds_sheet`                          | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_sounds_your_sounds`                    | `tap`                               | —                                                                                                                   |
| `settings_switch_confirm`                        | `tap`                               | —                                                                                                                   |
| `settings_switch_keep`                           | `tap`                               | —                                                                                                                   |
| `settings_switch_override`                       | `tap`                               | —                                                                                                                   |
| `settings_testers_begin_cta`                     | `tap`                               | —                                                                                                                   |
| `settings_testers_get_app_get_the_sales_x_sheet` | `tap`, `open`, `close`              | —                                                                                                                   |
| `settings_testers_get_app_not_now`               | `tap`                               | —                                                                                                                   |
| `settings_testers_join_form_business`            | `tap`                               | —                                                                                                                   |
| `settings_testers_join_form_cta`                 | `submit`                            | —                                                                                                                   |
| `settings_testers_join_form_phone_model`         | `tap`                               | —                                                                                                                   |
| `settings_testers_join_form_role`                | `change`                            | —                                                                                                                   |
| `settings_testers_join_form_switch_account`      | `tap`                               | —                                                                                                                   |
| `settings_testers_main_privacy_open`             | `tap`                               | —                                                                                                                   |
| `settings_testers_play_steps_cta`                | `tap`                               | —                                                                                                                   |
| `settings_testers_play_steps_not_found_title`    | `tap`                               | —                                                                                                                   |
| `settings_tests_again`                           | `tap`                               | —                                                                                                                   |
| `settings_tests_back`                            | `tap`                               | —                                                                                                                   |
| `settings_tests_clear`                           | `tap`                               | —                                                                                                                   |
| `settings_tests_company_mark`                    | `tap`                               | —                                                                                                                   |
| `settings_tests_company_mark_open`               | `tap`                               | —                                                                                                                   |
| `settings_tests_company_new`                     | `tap`                               | —                                                                                                                   |
| `settings_tests_company_open`                    | `tap`                               | —                                                                                                                   |
| `settings_tests_company_real`                    | `tap`                               | —                                                                                                                   |
| `settings_tests_lead_open`                       | `tap`                               | —                                                                                                                   |
| `settings_tests_leads_make`                      | `tap`                               | —                                                                                                                   |
| `settings_theme_select`                          | `change`                            | `dark`, `light`                                                                                                     |
| `settings_try_api_an_id_from_get`                | `tap`                               | —                                                                                                                   |
| `settings_try_api_request`                       | `tap`, `change`, `open`, `close`    | `calls`, `facts`, `leads`, `me`                                                                                     |
| `settings_try_api_send_request`                  | `submit`                            | —                                                                                                                   |
| `settings_try_api_typed`                         | `tap`                               | —                                                                                                                   |
| `settings_whatsapp_connect`                      | `tap`                               | `whatsapp`                                                                                                          |

### Sign-in

| Name                                           | Kind     | Values                                 |
| ---------------------------------------------- | -------- | -------------------------------------- |
| `signin_account_auth_account_password`         | `tap`    | —                                      |
| `signin_account_auth_account_password_email`   | `tap`    | —                                      |
| `signin_account_auth_back`                     | `tap`    | —                                      |
| `signin_account_auth_back_to_your_call`        | `tap`    | —                                      |
| `signin_account_auth_cancel`                   | `tap`    | —                                      |
| `signin_account_auth_change_email`             | `tap`    | —                                      |
| `signin_account_auth_check_code_sign_in`       | `tap`    | —                                      |
| `signin_account_auth_check_sign_in_status`     | `tap`    | —                                      |
| `signin_account_auth_code`                     | `tap`    | —                                      |
| `signin_account_auth_consent`                  | `toggle` | `off`, `on`                            |
| `signin_account_auth_create_a_learner_account` | `tap`    | —                                      |
| `signin_account_auth_dismiss`                  | `tap`    | —                                      |
| `signin_account_auth_forgot_your_password`     | `tap`    | —                                      |
| `signin_account_auth_i_finished_sign_in`       | `tap`    | —                                      |
| `signin_account_auth_other_sign_in_options`    | `tap`    | —                                      |
| `signin_account_auth_privacy_notice`           | `tap`    | —                                      |
| `signin_account_auth_send_code`                | `tap`    | —                                      |
| `signin_account_auth_show_password`            | `toggle` | `off`, `on`                            |
| `signin_account_auth_sign_in`                  | `submit` | —                                      |
| `signin_account_auth_terms`                    | `tap`    | —                                      |
| `signin_account_auth_try_again`                | `tap`    | —                                      |
| `signin_account_auth_use_my_existing_password` | `tap`    | —                                      |
| `signin_code_verify`                           | `submit` | —                                      |
| `signin_complete_auth_close_this_window`       | `tap`    | —                                      |
| `signin_email_address`                         | `tap`    | —                                      |
| `signin_email_open`                            | `tap`    | —                                      |
| `signin_email_send_code`                       | `submit` | —                                      |
| `signin_provider_continue`                     | `tap`    | `apple`, `facebook`, `google`, `pulse` |

### Welcome and workspace setup

| Name                                          | Kind     | Values      |
| --------------------------------------------- | -------- | ----------- |
| `welcome_business_name_skip`                  | `tap`    | —           |
| `welcome_business_type_skip`                  | `tap`    | —           |
| `welcome_company_closest_pick`                | `tap`    | —           |
| `welcome_company_start_with`                  | `tap`    | —           |
| `welcome_company_trade_found`                 | `tap`    | —           |
| `welcome_company_trade_more`                  | `tap`    | —           |
| `welcome_company_trade_own_words`             | `tap`    | —           |
| `welcome_company_trade_pick`                  | `tap`    | —           |
| `welcome_company_trade_search`                | `tap`    | —           |
| `welcome_company_trade_sheet`                 | `tap`    | —           |
| `welcome_company_try_again`                   | `tap`    | —           |
| `welcome_photo_file_choose`                   | `tap`    | —           |
| `welcome_photo_picker_open`                   | `tap`    | —           |
| `welcome_setup_flow_advance`                  | `tap`    | —           |
| `welcome_setup_flow_analyse_a_call_instead`   | `tap`    | —           |
| `welcome_setup_flow_apply_stages`             | `tap`    | —           |
| `welcome_setup_flow_back`                     | `tap`    | —           |
| `welcome_setup_flow_choose_a_character`       | `tap`    | —           |
| `welcome_setup_flow_create_my_business`       | `submit` | —           |
| `welcome_setup_flow_exit`                     | `tap`    | —           |
| `welcome_setup_flow_for_example_site_visit`   | `tap`    | —           |
| `welcome_setup_flow_go`                       | `tap`    | —           |
| `welcome_setup_flow_go_to_home`               | `tap`    | —           |
| `welcome_setup_flow_invite`                   | `tap`    | —           |
| `welcome_setup_flow_name_company_com_another` | `tap`    | —           |
| `welcome_setup_flow_photo`                    | `tap`    | —           |
| `welcome_setup_flow_pick`                     | `change` | —           |
| `welcome_setup_flow_pick_one_to_continue`     | `submit` | —           |
| `welcome_setup_flow_picked`                   | `toggle` | `off`, `on` |
| `welcome_setup_flow_send_invite`              | `submit` | —           |
| `welcome_setup_flow_start`                    | `tap`    | —           |
| `welcome_setup_flow_test_company`             | `toggle` | `off`, `on` |
| `welcome_setup_flow_try_again`                | `tap`    | —           |
| `welcome_setup_flow_your_business_name`       | `tap`    | —           |
| `welcome_start_answer_save`                   | `tap`    | —           |
| `welcome_start_answer_speak`                  | `tap`    | —           |
| `welcome_start_answer_words`                  | `tap`    | —           |
| `welcome_start_back`                          | `tap`    | —           |
| `welcome_start_fact_add`                      | `tap`    | —           |
| `welcome_start_fact_correct`                  | `tap`    | —           |
| `welcome_start_fact_keep`                     | `tap`    | —           |
| `welcome_start_fact_save`                     | `tap`    | —           |
| `welcome_start_fact_words`                    | `tap`    | —           |
| `welcome_start_keep`                          | `tap`    | —           |
| `welcome_start_later`                         | `tap`    | —           |
| `welcome_start_not_ours`                      | `tap`    | —           |
| `welcome_start_ours`                          | `tap`    | —           |
| `welcome_start_question_skip`                 | `tap`    | —           |
| `welcome_start_to_leads`                      | `tap`    | —           |
| `welcome_start_website`                       | `tap`    | —           |

### Choosing a place, invitations and no access

| Feature                             | Events          | Values |
| ----------------------------------- | --------------- | ------ |
| `door_account_delete_account`       | `tap`           | —      |
| `door_account_open`                 | `tap`           | —      |
| `door_account_other_account`        | `tap`           | —      |
| `door_account_sheet`                | `open`, `close` | —      |
| `no_company_main_set_up`            | `tap`           | —      |
| `org_invites_not_now`               | `tap`           | —      |
| `org_invites_other_account`         | `tap`           | —      |
| `places_bar_back`                   | `tap`           | —      |
| `places_list_search`                | `tap`           | —      |
| `signed_in_main_open`               | `tap`           | —      |
| `signed_in_other_account`           | `tap`           | —      |
| `team_steps_start_company`          | `tap`           | —      |
| `welcome_invite_own_business`       | `tap`           | —      |
| `welcome_joined_add_photo`          | `tap`           | —      |
| `welcome_setup_flow_connect_apps`   | `tap`           | —      |
| `workspace_no_access_other_account` | `tap`           | —      |
| `workspace_no_access_own_calls`     | `tap`           | —      |
