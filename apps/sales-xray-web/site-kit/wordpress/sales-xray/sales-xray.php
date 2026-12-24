<?php
/**
 * Plugin Name:       Sales XRay
 * Plugin URI:        https://app.salesxray.in
 * Description:       Every enquiry form on this site becomes a lead in Sales XRay, with the page and the ad it came from. Paste your key once.
 * Version:           1.0.0
 * Requires at least: 5.7
 * Requires PHP:      7.2
 * Author:            Authority Closers
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       sales-xray
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const SALES_XRAY_OPTION = 'sales_xray_website_key';
const SALES_XRAY_SCRIPT = 'https://app.salesxray.in/sx.js';

/** The key as kept: exactly a website key, or nothing. */
function sales_xray_clean_key( $value ) {
	$value = is_string( $value ) ? trim( $value ) : '';
	// The whole line pasted by habit: its key is what is meant.
	if ( preg_match( '/sxw_[A-Za-z0-9_-]{20,64}/', $value, $found ) ) {
		return $found[0];
	}
	if ( '' !== $value && function_exists( 'add_settings_error' ) ) {
		add_settings_error(
			SALES_XRAY_OPTION,
			'sales_xray_key',
			__( 'That is not a Sales XRay website key. It starts with sxw_.', 'sales-xray' )
		);
		return (string) get_option( SALES_XRAY_OPTION, '' );
	}
	return '';
}

/** The one line, in every public page's head. */
function sales_xray_line() {
	$key = sales_xray_clean_key( get_option( SALES_XRAY_OPTION, '' ) );
	if ( '' === $key ) {
		return;
	}
	// phpcs:ignore WordPress.WP.EnqueuedResources.NonEnqueuedScript -- it needs its data-key.
	printf(
		'<script src="%s" data-key="%s" async></script>' . "\n",
		esc_url( SALES_XRAY_SCRIPT ),
		esc_attr( $key )
	);
}
add_action( 'wp_head', 'sales_xray_line', 5 );

function sales_xray_settings() {
	register_setting(
		'sales_xray',
		SALES_XRAY_OPTION,
		array(
			'type'              => 'string',
			'sanitize_callback' => 'sales_xray_clean_key',
			'default'           => '',
		)
	);
}
add_action( 'admin_init', 'sales_xray_settings' );

function sales_xray_menu() {
	add_options_page( 'Sales XRay', 'Sales XRay', 'manage_options', 'sales-xray', 'sales_xray_page' );
}
add_action( 'admin_menu', 'sales_xray_menu' );

function sales_xray_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$key = (string) get_option( SALES_XRAY_OPTION, '' );
	?>
	<div class="wrap">
		<h1>Sales XRay</h1>
		<form method="post" action="options.php">
			<?php settings_fields( 'sales_xray' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="sales-xray-key"><?php esc_html_e( 'Website key', 'sales-xray' ); ?></label></th>
					<td>
						<input id="sales-xray-key" class="regular-text code" type="text" name="<?php echo esc_attr( SALES_XRAY_OPTION ); ?>" value="<?php echo esc_attr( $key ); ?>" placeholder="sxw_…" autocomplete="off" />
						<p class="description"><?php esc_html_e( 'In Sales XRay: Lead sources, Add website, WordPress, Copy key.', 'sales-xray' ); ?></p>
					</td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
		<?php if ( '' !== $key ) : ?>
			<p><a class="button" href="<?php echo esc_url( add_query_arg( 'sx_check', '1', home_url( '/' ) ) ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'Open the site and check', 'sales-xray' ); ?></a></p>
		<?php endif; ?>
	</div>
	<?php
}

function sales_xray_links( $links ) {
	array_unshift(
		$links,
		'<a href="' . esc_url( admin_url( 'options-general.php?page=sales-xray' ) ) . '">' . esc_html__( 'Settings', 'sales-xray' ) . '</a>'
	);
	return $links;
}
add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), 'sales_xray_links' );
