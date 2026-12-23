<?php
/**
 * Plugin Name: WCRM Connector
 * Description: Sends your WooCommerce orders to WCRM for WhatsApp order updates, and (if you switch it on) reminders for unfinished checkouts.
 * Version: 1.0.0
 * Author: TECHNO WORLD
 * Author URI: https://www.technoworld1988.com
 * License: GPL-2.0-or-later
 * Requires at least: 6.4
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce
 * Text Domain: wcrm-connector
 *
 * How it works
 *  - You paste one connection code from WCRM. The plugin creates two normal
 *    WooCommerce webhooks (order created, order updated) signed with your key.
 *  - Checkout reminders are off until you switch them on. A shopper's details
 *    are sent before they order ONLY if they tick the WhatsApp box themselves.
 */

defined( 'ABSPATH' ) || exit;

const WCRM_OPT   = 'wcrm_connector';
const WCRM_FIELD = 'wcrm/whatsapp-optin';

add_action( 'before_woocommerce_init', function () {
	if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', __FILE__, true );
	}
} );

function wcrm_options() {
	return wp_parse_args(
		get_option( WCRM_OPT, array() ),
		array(
			'endpoint' => '',
			'secret'   => '',
			'carts'    => false,
			'label'    => 'Send me order updates and cart reminders on WhatsApp',
			'hooks'    => array(),
		)
	);
}

/** "wcrm1.<base64url json>" → endpoint + secret, or null. */
function wcrm_read_code( $code ) {
	$code = trim( (string) $code );
	if ( 0 !== strpos( $code, 'wcrm1.' ) ) {
		return null;
	}
	$json = base64_decode( strtr( substr( $code, 6 ), '-_', '+/' ), true );
	$data = $json ? json_decode( $json, true ) : null;
	if ( ! is_array( $data ) || empty( $data['u'] ) || empty( $data['s'] ) ) {
		return null;
	}
	$url = esc_url_raw( $data['u'], array( 'https' ) );
	if ( ! $url && defined( 'WCRM_ALLOW_HTTP' ) && WCRM_ALLOW_HTTP ) {
		$url = esc_url_raw( $data['u'], array( 'http' ) );
	}
	if ( ! $url || ! preg_match( '#/api/store/[0-9a-f]{32}$#', $url ) || ! preg_match( '/^[0-9a-f]{64}$/', $data['s'] ) ) {
		return null;
	}
	return array( 'endpoint' => $url, 'secret' => $data['s'] );
}

/* ---------------------------------------------------------------- webhooks */

function wcrm_delete_hooks( $ids ) {
	foreach ( (array) $ids as $id ) {
		try {
			$hook = wc_get_webhook( (int) $id );
			if ( $hook ) {
				$hook->delete( true );
			}
		} catch ( Exception $e ) {
			continue; // Already removed by hand.
		}
	}
}

function wcrm_create_hooks( $endpoint, $secret ) {
	$ids = array();
	foreach ( array( 'order.created' => 'WCRM: new order', 'order.updated' => 'WCRM: order updated' ) as $topic => $name ) {
		$hook = new WC_Webhook();
		$hook->set_name( $name );
		$hook->set_user_id( get_current_user_id() );
		$hook->set_topic( $topic );
		$hook->set_secret( $secret );
		$hook->set_delivery_url( $endpoint );
		$hook->set_api_version( 'wp_api_v3' );
		$hook->set_status( 'active' );
		$ids[] = $hook->save();
	}
	return $ids;
}

/* ---------------------------------------------------------------- settings */

add_action( 'admin_menu', function () {
	add_submenu_page( 'woocommerce', 'WCRM', 'WCRM', 'manage_woocommerce', 'wcrm-connector', 'wcrm_settings_page' );
}, 99 );

add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), function ( $links ) {
	array_unshift( $links, '<a href="' . esc_url( admin_url( 'admin.php?page=wcrm-connector' ) ) . '">' . esc_html__( 'Settings', 'wcrm-connector' ) . '</a>' );
	return $links;
} );

add_action( 'admin_post_wcrm_save', function () {
	if ( ! current_user_can( 'manage_woocommerce' ) ) {
		wp_die( 'Not allowed', 403 );
	}
	check_admin_referer( 'wcrm_save' );
	$opt = wcrm_options();
	$msg = 'saved';

	if ( isset( $_POST['wcrm_disconnect'] ) ) {
		wcrm_delete_hooks( $opt['hooks'] );
		$opt = array_merge( $opt, array( 'endpoint' => '', 'secret' => '', 'hooks' => array(), 'carts' => false ) );
		$msg = 'disconnected';
	} else {
		$opt['carts'] = ! empty( $_POST['wcrm_carts'] );
		$label        = isset( $_POST['wcrm_label'] ) ? sanitize_text_field( wp_unslash( $_POST['wcrm_label'] ) ) : '';
		if ( $label ) {
			$opt['label'] = mb_substr( $label, 0, 150 );
		}
		$code = isset( $_POST['wcrm_code'] ) ? sanitize_text_field( wp_unslash( $_POST['wcrm_code'] ) ) : '';
		if ( $code ) {
			$read = wcrm_read_code( $code );
			if ( $read ) {
				wcrm_delete_hooks( $opt['hooks'] );
				$opt          = array_merge( $opt, $read );
				$opt['hooks'] = wcrm_create_hooks( $read['endpoint'], $read['secret'] );
				$msg          = 'connected';
			} else {
				$msg = 'badcode';
			}
		}
	}
	update_option( WCRM_OPT, $opt, false );
	wp_safe_redirect( admin_url( 'admin.php?page=wcrm-connector&wcrm=' . $msg ) );
	exit;
} );

function wcrm_settings_page() {
	$opt   = wcrm_options();
	$notes = array(
		'saved'        => array( 'success', __( 'Saved.', 'wcrm-connector' ) ),
		'connected'    => array( 'success', __( 'Connected. New orders will now appear in WCRM.', 'wcrm-connector' ) ),
		'disconnected' => array( 'success', __( 'Disconnected. Nothing more will be sent.', 'wcrm-connector' ) ),
		'badcode'      => array( 'error', __( 'That code is not right. Copy the whole code from WCRM → Settings → Online store.', 'wcrm-connector' ) ),
	);
	$key = isset( $_GET['wcrm'] ) ? sanitize_key( $_GET['wcrm'] ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
	$off = 0;
	foreach ( (array) $opt['hooks'] as $id ) {
		try {
			$hook = wc_get_webhook( (int) $id );
		} catch ( Exception $e ) {
			$hook = null;
		}
		if ( ! $hook || 'active' !== $hook->get_status() ) {
			++$off;
		}
	}
	?>
	<div class="wrap">
		<h1>WCRM</h1>
		<?php if ( isset( $notes[ $key ] ) ) : ?>
			<div class="notice notice-<?php echo esc_attr( $notes[ $key ][0] ); ?>"><p><?php echo esc_html( $notes[ $key ][1] ); ?></p></div>
		<?php endif; ?>
		<?php if ( $opt['endpoint'] && $off ) : ?>
			<div class="notice notice-error"><p><?php esc_html_e( 'WooCommerce has switched the connection off after failed deliveries. Paste your connection code again to restart it.', 'wcrm-connector' ); ?></p></div>
		<?php endif; ?>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="wcrm_save">
			<?php wp_nonce_field( 'wcrm_save' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th><?php esc_html_e( 'Status', 'wcrm-connector' ); ?></th>
					<td><strong><?php echo $opt['endpoint'] ? esc_html__( 'Connected', 'wcrm-connector' ) : esc_html__( 'Not connected', 'wcrm-connector' ); ?></strong></td>
				</tr>
				<tr>
					<th><label for="wcrm_code"><?php esc_html_e( 'Connection code', 'wcrm-connector' ); ?></label></th>
					<td>
						<input type="password" autocomplete="off" class="large-text code" id="wcrm_code" name="wcrm_code" value="" placeholder="wcrm1.…">
						<p class="description"><?php esc_html_e( 'In WCRM open Settings → Online store, choose your shop and copy its connection code.', 'wcrm-connector' ); ?></p>
					</td>
				</tr>
				<tr>
					<th><?php esc_html_e( 'Checkout reminders', 'wcrm-connector' ); ?></th>
					<td>
						<label><input type="checkbox" name="wcrm_carts" value="1" <?php checked( $opt['carts'] ); ?>> <?php esc_html_e( 'Show a WhatsApp tick box at checkout, and remind shoppers who ticked it but did not finish', 'wcrm-connector' ); ?></label>
						<p class="description"><?php esc_html_e( 'If a shopper does not tick the box, nothing is sent before they order. Mention WhatsApp messages in your privacy policy.', 'wcrm-connector' ); ?></p>
					</td>
				</tr>
				<tr>
					<th><label for="wcrm_label"><?php esc_html_e( 'Tick box text', 'wcrm-connector' ); ?></label></th>
					<td><input type="text" class="large-text" maxlength="150" id="wcrm_label" name="wcrm_label" value="<?php echo esc_attr( $opt['label'] ); ?>"></td>
				</tr>
			</table>
			<?php submit_button( __( 'Save', 'wcrm-connector' ), 'primary', 'submit', false ); ?>
			<?php if ( $opt['endpoint'] ) : ?>
				<?php submit_button( __( 'Disconnect', 'wcrm-connector' ), 'secondary', 'wcrm_disconnect', false ); ?>
			<?php endif; ?>
		</form>
	</div>
	<?php
}

/* ---------------------------------------------------------- checkout tick box */

function wcrm_carts_on() {
	$opt = wcrm_options();
	return $opt['endpoint'] && $opt['secret'] && $opt['carts'];
}

// Block checkout.
add_action( 'woocommerce_init', function () {
	if ( wcrm_carts_on() && function_exists( 'woocommerce_register_additional_checkout_field' ) ) {
		$opt = wcrm_options();
		woocommerce_register_additional_checkout_field(
			array(
				'id'       => WCRM_FIELD,
				'label'    => $opt['label'],
				'location' => 'contact',
				'type'     => 'checkbox',
			)
		);
	}
} );

// Classic checkout.
add_filter( 'woocommerce_checkout_fields', function ( $fields ) {
	if ( wcrm_carts_on() ) {
		$opt = wcrm_options();
		$fields['billing']['billing_wcrm_optin'] = array(
			'type'     => 'checkbox',
			'label'    => $opt['label'],
			'required' => false,
			'priority' => 105,
			'class'    => array( 'form-row-wide' ),
		);
	}
	return $fields;
} );

add_action( 'wp_enqueue_scripts', function () {
	if ( ! wcrm_carts_on() || ! function_exists( 'is_checkout' ) || ! is_checkout() || is_order_received_page() ) {
		return;
	}
	wp_enqueue_script( 'wcrm-checkout', plugins_url( 'checkout.js', __FILE__ ), array(), '1.0.0', true );
	wp_localize_script(
		'wcrm-checkout',
		'wcrmCheckout',
		array(
			'url'   => WC_AJAX::get_endpoint( 'wcrm_cart' ),
			'nonce' => wp_create_nonce( 'wcrm_cart' ),
		)
	);
} );

/* ------------------------------------------------------------- send the cart */

function wcrm_send( $payload ) {
	$opt  = wcrm_options();
	$body = wp_json_encode( $payload );
	wp_remote_post(
		$opt['endpoint'],
		array(
			'timeout'  => 5,
			'blocking' => false,
			'headers'  => array(
				'Content-Type'           => 'application/json',
				'X-WC-Webhook-Topic'     => 'wcrm.cart',
				// phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
				'X-WC-Webhook-Signature' => base64_encode( hash_hmac( 'sha256', $body, $opt['secret'], true ) ),
			),
			'body'     => $body,
		)
	);
}

add_action( 'wc_ajax_wcrm_cart', function () {
	check_ajax_referer( 'wcrm_cart', 'nonce' );
	if ( ! wcrm_carts_on() || ! WC()->cart || ! WC()->session ) {
		wp_send_json( array( 'ok' => false ) );
	}
	$post  = wp_unslash( $_POST );
	$optin = isset( $post['optin'] ) && '1' === $post['optin'];
	$id    = WC()->session->get( 'wcrm_cart' );

	if ( ! $optin ) {
		// Un-ticked again: close what we sent earlier.
		if ( $id ) {
			wcrm_send( array( 'cart_id' => $id, 'items' => array() ) );
			WC()->session->set( 'wcrm_cart', null );
		}
		wp_send_json( array( 'ok' => true ) );
	}

	$phone = isset( $post['phone'] ) ? sanitize_text_field( $post['phone'] ) : '';
	if ( strlen( preg_replace( '/\D/', '', $phone ) ) < 7 || WC()->cart->is_empty() ) {
		wp_send_json( array( 'ok' => false ) );
	}
	if ( ! $id ) {
		$id = bin2hex( random_bytes( 16 ) );
		WC()->session->set( 'wcrm_cart', $id );
	}

	$items = array();
	$keep  = array();
	foreach ( WC()->cart->get_cart() as $line ) {
		$product = $line['data'];
		$items[] = array(
			'name'     => wp_strip_all_tags( $product->get_name() ),
			'quantity' => $line['quantity'],
			'price'    => (float) $product->get_price(),
		);
		$keep[]  = array( $line['product_id'], $line['quantity'], $line['variation_id'], $line['variation'] );
	}
	// So the link also works on another device. Products only, no personal data.
	set_transient( 'wcrm_cart_' . $id, $keep, WEEK_IN_SECONDS );

	wcrm_send(
		array(
			'cart_id'     => $id,
			'name'        => isset( $post['name'] ) ? sanitize_text_field( $post['name'] ) : '',
			'phone'       => $phone,
			'country'     => isset( $post['country'] ) ? sanitize_text_field( $post['country'] ) : WC()->countries->get_base_country(),
			'email'       => isset( $post['email'] ) ? sanitize_email( $post['email'] ) : '',
			'items'       => $items,
			'total'       => (float) WC()->cart->get_total( 'edit' ),
			'currency'    => get_woocommerce_currency(),
			'recover_url' => add_query_arg( 'wcrm_cart', $id, wc_get_checkout_url() ),
			'updated_at'  => gmdate( 'Y-m-d\TH:i:s' ),
		)
	);
	wp_send_json( array( 'ok' => true ) );
} );

/** Reminder link: refill the cart if this device has none. */
add_action( 'template_redirect', function () {
	if ( empty( $_GET['wcrm_cart'] ) || ! function_exists( 'WC' ) || ! WC()->cart ) { // phpcs:ignore WordPress.Security.NonceVerification
		return;
	}
	$id = sanitize_key( $_GET['wcrm_cart'] ); // phpcs:ignore WordPress.Security.NonceVerification
	if ( preg_match( '/^[0-9a-f]{32}$/', $id ) && WC()->cart->is_empty() ) {
		$lines = get_transient( 'wcrm_cart_' . $id );
		foreach ( is_array( $lines ) ? $lines : array() as $l ) {
			WC()->cart->add_to_cart( $l[0], $l[1], $l[2], $l[3] );
		}
	}
	wp_safe_redirect( wc_get_checkout_url() );
	exit;
}, 5 );

/** Order placed: link it to the cart and start a fresh one next time. */
function wcrm_order_placed( $order ) {
	$order = $order instanceof WC_Order ? $order : wc_get_order( $order );
	if ( ! $order || ! WC()->session ) {
		return;
	}
	$id = WC()->session->get( 'wcrm_cart' );
	if ( $id ) {
		$order->update_meta_data( '_wcrm_cart', $id );
		$order->save();
		WC()->session->set( 'wcrm_cart', null );
	}
}
add_action( 'woocommerce_checkout_order_processed', 'wcrm_order_placed' );
add_action( 'woocommerce_store_api_checkout_order_processed', 'wcrm_order_placed' );

/* ----------------------------------------------------------------- clean up */

register_deactivation_hook( __FILE__, function () {
	$opt = wcrm_options();
	if ( function_exists( 'wc_get_webhook' ) ) {
		wcrm_delete_hooks( $opt['hooks'] );
	}
	delete_option( WCRM_OPT );
} );
