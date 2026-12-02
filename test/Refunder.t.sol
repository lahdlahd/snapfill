// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ReactiveTest, FeeMode, CallbackResult} from "reactive-test-lib/ReactiveTest.sol";
import {OmniConstants} from "reactive-test-lib/OmniConstants.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";

import {OriginSettler} from "../src/OriginSettler.sol";
import {DestinationSettler} from "../src/DestinationSettler.sol";
import {SnapfillReactive} from "../src/SnapfillReactive.sol";
import {SnapfillRefunder} from "../src/SnapfillRefunder.sol";
import {RefundRelay} from "../src/RefundRelay.sol";
import {TestToken} from "../src/TestToken.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";

/// @notice Automatic refunds, on Reactive's Omni test harness, next to the unchanged settlement loop:
///         Open (Base) -> SnapfillRefunder tracks it -> Cron1000 tick after deadline + grace
///         -> refundExpired() callback -> RefundRelay -> OriginSettler.refund() -> user repaid.
contract RefunderTest is ReactiveTest {
    uint256 constant LASNA = 5318007;
    uint256 constant BASE_SEPOLIA = 84532;
    uint256 constant UNICHAIN_SEPOLIA = 1301;
    uint256 constant REFUND_GRACE = 15 minutes;

    bytes32 constant AUTO_REFUNDED = keccak256("AutoRefunded(bytes32)");
    bytes32 constant REFUND_SKIPPED = keccak256("RefundSkipped(bytes32,bytes)");
    bytes32 constant SETTLED_TOPIC =
        keccak256("Settled(bytes32,address,uint256,uint256,bytes32,uint256,uint64)");

    address user = makeAddr("user");
    address recipient = makeAddr("recipient");
    address solver = makeAddr("solver");
    address solverRepay = makeAddr("solverRepay");
    address stranger = makeAddr("stranger");

    TestToken baseToken;
    TestToken uniToken;
    OriginSettler origin;
    DestinationSettler dest;
    SnapfillReactive reactive;
    SnapfillRefunder refunder;
    RefundRelay relay;
    address baseProxy;
    uint256 cronBlock = 1000;

    function setUp() public {
        vm.warp(1_764_000_000);
        _reactiveSetUp(LASNA);
        baseProxy = _registerChain(BASE_SEPOLIA);
        _registerChain(UNICHAIN_SEPOLIA);

        // The existing deployment, exactly as before.
        _switchToChain(UNICHAIN_SEPOLIA);
        uniToken = new TestToken();
        dest = new DestinationSettler();
        _switchToChain(LASNA);
        reactive = new SnapfillReactive(BASE_SEPOLIA, UNICHAIN_SEPOLIA);
        _switchToChain(BASE_SEPOLIA);
        baseToken = new TestToken();
        origin = new OriginSettler(
            IPayable(payable(baseProxy)), address(reactive), UNICHAIN_SEPOLIA, address(dest), REFUND_GRACE
        );
        _switchToChain(LASNA);
        reactive.configure(address(origin), address(dest));

        // The add-on: refunder on Lasna, relay on Base, then configure.
        refunder = new SnapfillRefunder(
            BASE_SEPOLIA, address(origin), UNICHAIN_SEPOLIA, address(dest), REFUND_GRACE
        );
        _switchToChain(BASE_SEPOLIA);
        relay = new RefundRelay(IPayable(payable(baseProxy)), address(refunder), address(origin));
        _switchToChain(LASNA);
        refunder.configure(address(relay));

        _registerContract(LASNA, address(reactive));
        _registerContract(LASNA, address(refunder));
        _registerContract(BASE_SEPOLIA, address(origin));
        _registerContract(BASE_SEPOLIA, address(relay));
        _registerContract(BASE_SEPOLIA, address(baseToken));
        _registerContract(UNICHAIN_SEPOLIA, address(dest));
        _registerContract(UNICHAIN_SEPOLIA, address(uniToken));

        baseToken.mint(user, 1_000e6);
        uniToken.mint(solver, 1_000e6);
        vm.prank(user);
        baseToken.approve(address(origin), type(uint256).max);
        vm.prank(solver);
        uniToken.approve(address(dest), type(uint256).max);
    }

    // ------------------------------------------------------------------ helpers

    function _open(uint256 inAmt) internal returns (bytes32 id, OrderLib.Order memory o) {
        _switchToChain(BASE_SEPOLIA);
        uint32 deadline = uint32(block.timestamp + 10 minutes);
        o = OrderLib.Order({
            originChainId: BASE_SEPOLIA,
            originSettler: address(origin),
            user: user,
            nonce: origin.nonces(user),
            inputToken: address(baseToken),
            inputAmount: inAmt,
            destChainId: UNICHAIN_SEPOLIA,
            destSettler: address(dest),
            outputToken: address(uniToken),
            outputAmount: inAmt - inAmt / 1000,
            recipient: recipient,
            fillDeadline: deadline
        });
        vm.prank(user);
        id = origin.open(address(baseToken), inAmt, address(uniToken), o.outputAmount, recipient, deadline);
    }

    /// Delivers everything pending on Lasna (Open/Settled/Refunded logs and any callbacks they cause).
    function _settleLogs() internal returns (CallbackResult[] memory) {
        _switchToChain(LASNA);
        return _reactUntilQuiescent(FeeMode.Subsidized, 10);
    }

    /// One Cron1000 tick, then everything it causes (callbacks, and the Refunded logs they emit).
    function _tick() internal returns (CallbackResult[] memory) {
        _switchToChain(LASNA);
        _emitCron(cronBlock);
        cronBlock += 1000;
        return _reactUntilQuiescent(FeeMode.Subsidized, 10);
    }

    function _toRefundable(OrderLib.Order memory o) internal {
        vm.warp(uint256(o.fillDeadline) + REFUND_GRACE + refunder.MARGIN() + 1);
    }

    function _state(bytes32 id) internal view returns (SnapfillRefunder.State s) {
        (s,,,) = refunder.tracks(id);
    }

    function _status(bytes32 id) internal view returns (OriginSettler.Status s) {
        (s,,,,,) = origin.orders(id);
    }

    function _refundCallbacks(CallbackResult[] memory r) internal view returns (uint256 n) {
        for (uint256 i; i < r.length; ++i) {
            if (r[i].recipient == address(relay)) ++n;
        }
    }

    // ------------------------------------------------------------------ the feature

    function test_expiredOrder_isRefundedAutomatically() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Pending), "tracked once opened");
        assertEq(baseToken.balanceOf(user), 900e6);

        _toRefundable(o);
        CallbackResult[] memory r = _tick();

        assertEq(_refundCallbacks(r), 1, "one refund callback");
        for (uint256 i; i < r.length; ++i) {
            if (r[i].recipient != address(relay)) continue;
            assertTrue(r[i].success, "callback delivered");
            assertEq(r[i].sender, address(refunder), "injected sender is the refunder");
        }
        assertEq(baseToken.balanceOf(user), 1_000e6, "user made whole");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Refunded));
        _assertEmitted(address(relay), AUTO_REFUNDED);
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed), "Refunded log closes the track");
        assertEq(refunder.queueLength(), 0);
    }

    function test_noRefundBeforeDeadlinePlusGracePlusMargin() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();

        vm.warp(uint256(o.fillDeadline) + 1); // expired, but inside the grace period
        assertEq(_refundCallbacks(_tick()), 0, "nothing during grace");

        vm.warp(uint256(o.fillDeadline) + REFUND_GRACE + refunder.MARGIN()); // exactly at the margin
        assertEq(_refundCallbacks(_tick()), 0, "nothing until the margin has passed");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Open));

        vm.warp(block.timestamp + 1);
        assertEq(_refundCallbacks(_tick()), 1, "refunded on the first tick after");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Refunded));
    }

    function test_settledOrder_isNeverRefunded() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _switchToChain(UNICHAIN_SEPOLIA);
        vm.prank(solver);
        dest.fill(o, solverRepay);
        _settleLogs(); // SnapfillReactive settles; the refunder sees Settled and closes the track

        assertEq(baseToken.balanceOf(solverRepay), 100e6, "settlement unchanged by the add-on");
        _assertEmitted(address(origin), SETTLED_TOPIC);
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed));

        _toRefundable(o);
        assertEq(_refundCallbacks(_tick()), 0, "no refund for a settled order");
        assertEq(baseToken.balanceOf(solverRepay), 100e6);
        assertEq(baseToken.balanceOf(user), 900e6, "user paid for the fill, as agreed");
    }

    function test_filledOrder_withStuckSettlement_isNotAutoRefunded() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        // The solver fills, but its repayment callback fails to land (e.g. OriginSettler out of funds).
        vm.mockCallRevert(
            address(origin), abi.encodeWithSelector(OriginSettler.settle.selector), "settlement down"
        );
        _switchToChain(UNICHAIN_SEPOLIA);
        vm.prank(solver);
        dest.fill(o, solverRepay);
        _settleLogs();
        vm.clearMockedCalls();
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed), "the fill closes the track");

        _toRefundable(o);
        assertEq(_refundCallbacks(_tick()), 0, "a filled order is the solver's: no automatic refund");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Open), "left for retrySettlement");
    }

    function test_longQueue_scanIsBounded_cursorCoversAll() public {
        // 120 orders, all due: MAX_SCAN (100) examined per tick, MAX_PER_TICK (10) acted on.
        OrderLib.Order memory last;
        baseToken.mint(user, 10_000e6);
        for (uint256 k; k < 120; ++k) {
            (, last) = _open(1e6);
        }
        _settleLogs();
        _toRefundable(last);
        uint256 total;
        for (uint256 t; t < 13; ++t) {
            total += _refundCallbacks(_tick());
        }
        assertEq(total, 120, "every order refunded across ticks");
        assertEq(refunder.queueLength(), 0);
    }

    function test_manualRefund_closesTrack_noCallback() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        _toRefundable(o);
        _switchToChain(BASE_SEPOLIA);
        vm.prank(stranger);
        origin.refund(id); // anyone may refund by hand first
        _settleLogs();
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed));
        assertEq(_refundCallbacks(_tick()), 0, "nothing left to do");
        assertEq(baseToken.balanceOf(user), 1_000e6, "refunded exactly once");
    }

    function test_refundRequestedOnce_whileWaitingForConfirmation() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        // Make the callback fail to land: no Refunded log can come back.
        vm.mockCallRevert(address(origin), abi.encodeWithSelector(OriginSettler.refund.selector, id), "down");
        _toRefundable(o);
        assertEq(_refundCallbacks(_tick()), 1, "first request");
        _assertEmitted(address(relay), REFUND_SKIPPED);
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Requested));

        vm.warp(block.timestamp + 10 minutes);
        assertEq(_refundCallbacks(_tick()), 0, "no repeat inside RETRY_AFTER");
        assertEq(baseToken.balanceOf(user), 900e6, "nothing moved while refund() failed");
    }

    function test_retriesThenGivesUp_boundedCost() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        vm.mockCallRevert(address(origin), abi.encodeWithSelector(OriginSettler.refund.selector, id), "down");
        _toRefundable(o);

        uint256 total = _refundCallbacks(_tick());
        for (uint256 k; k < 5; ++k) {
            vm.warp(block.timestamp + refunder.RETRY_AFTER() + 1);
            total += _refundCallbacks(_tick());
        }
        assertEq(total, refunder.MAX_ATTEMPTS(), "at most MAX_ATTEMPTS callbacks");
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed), "gave up");
        assertEq(refunder.queueLength(), 0);

        // Refund by hand still works once refund() is available again.
        vm.clearMockedCalls();
        _switchToChain(BASE_SEPOLIA);
        origin.refund(id);
        assertEq(baseToken.balanceOf(user), 1_000e6);
    }

    function test_retryAfterRecovery_refunds() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        vm.mockCallRevert(address(origin), abi.encodeWithSelector(OriginSettler.refund.selector, id), "down");
        _toRefundable(o);
        _tick();
        vm.clearMockedCalls();
        vm.warp(block.timestamp + refunder.RETRY_AFTER() + 1);
        assertEq(_refundCallbacks(_tick()), 1, "second attempt");
        assertEq(baseToken.balanceOf(user), 1_000e6);
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Closed));
    }

    function test_tickIsBounded_restNextTick() public {
        OrderLib.Order memory last;
        for (uint256 k; k < 12; ++k) {
            (, last) = _open(10e6);
        }
        _settleLogs();
        assertEq(refunder.queueLength(), 12);
        _toRefundable(last);
        assertEq(_refundCallbacks(_tick()), refunder.MAX_PER_TICK(), "bounded per tick");
        assertEq(_refundCallbacks(_tick()), 2, "the rest on the next tick");
        assertEq(baseToken.balanceOf(user), 1_000e6, "all 12 refunded");
        assertEq(refunder.queueLength(), 0);
    }

    function test_duplicateOpenLog_tracksOnce() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        // Replay the same Open into react() through the system contract path.
        IReactive.LogRecord memory l;
        l.chainId = BASE_SEPOLIA;
        l.contractAddress = address(origin);
        l.topic0 = refunder.OPEN_TOPIC_0();
        l.topic1 = uint256(id);
        l.topic2 = uint256(uint160(user));
        l.data = abi.encode(o);
        l.opCode = 3;
        vm.prank(0x8888888888888888888888888888888888888888);
        refunder.react(l);
        assertEq(refunder.queueLength(), 1, "still one entry");
        _toRefundable(o);
        assertEq(_refundCallbacks(_tick()), 1);
    }

    function test_mixedQueue_onlyExpiredUnsettledRefunded() public {
        (bytes32 a, OrderLib.Order memory oa) = _open(10e6); // will expire
        (bytes32 b, OrderLib.Order memory ob) = _open(20e6); // will be settled
        _switchToChain(UNICHAIN_SEPOLIA);
        vm.prank(solver);
        dest.fill(ob, solverRepay);
        _settleLogs();
        vm.warp(block.timestamp + 5 minutes);
        (bytes32 c,) = _open(30e6); // opened later: not yet refundable when a is
        _settleLogs();

        _toRefundable(oa);
        assertEq(_refundCallbacks(_tick()), 1);
        assertEq(uint8(_status(a)), uint8(OriginSettler.Status.Refunded));
        assertEq(uint8(_status(b)), uint8(OriginSettler.Status.Settled));
        assertEq(uint8(_status(c)), uint8(OriginSettler.Status.Open), "c not due yet");
        assertEq(refunder.queueLength(), 1, "only c left");
    }

    /// With real fees: the refunder pays for its reacts and ticks, the relay pays for the callback, and
    /// neither ends up owing anything (unpaid fees would stop Reactive from serving it).
    function test_meteredFees_refunderAndRelayPayTheirWay() public {
        _fund(address(refunder), 1 ether);
        _fund(address(relay), 0.1 ether);
        vm.txGasPrice(1 gwei);
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _switchToChain(LASNA);
        _reactUntilQuiescent(FeeMode.Metered, 10);
        _toRefundable(o);

        uint256 rfBefore = address(refunder).balance;
        uint256 rlBefore = address(relay).balance;
        _emitCron(cronBlock);
        CallbackResult[] memory r = _reactUntilQuiescent(FeeMode.Metered, 10);

        assertEq(_refundCallbacks(r), 1);
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Refunded));
        assertLt(address(refunder).balance, rfBefore, "refunder paid for the tick");
        assertLt(address(relay).balance, rlBefore, "relay paid for the callback");
        assertEq(IPayable(payable(OmniConstants.SYSTEM_ADDR)).debt(address(refunder)), 0, "no debt");
        assertEq(IPayable(payable(baseProxy)).debt(address(relay)), 0, "no debt");
    }

    // ------------------------------------------------------------------ authorisation

    function test_relay_rejectsDirectCaller() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _toRefundable(o);
        _switchToChain(BASE_SEPOLIA);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, baseProxy));
        relay.refundExpired(address(refunder), id);
    }

    function test_relay_rejectsOtherReactiveContract() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _toRefundable(o);
        _switchToChain(BASE_SEPOLIA);
        vm.prank(baseProxy);
        vm.expectRevert(
            abi.encodeWithSelector(
                AbstractCallback.CallbackNotAuthorized.selector, address(reactive), address(refunder)
            )
        );
        relay.refundExpired(address(reactive), id); // even our own settlement contract is refused
    }

    function test_relay_cannotRefundEarly_orTwice() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _switchToChain(BASE_SEPOLIA);
        vm.prank(baseProxy);
        vm.expectEmit(true, false, false, false, address(relay));
        emit RefundRelay.RefundSkipped(id, "");
        relay.refundExpired(address(refunder), id); // early: refund() reverts, relay catches it
        assertEq(
            uint8(_status(id)), uint8(OriginSettler.Status.Open), "early refund refused by OriginSettler"
        );

        _toRefundable(o);
        vm.prank(baseProxy);
        relay.refundExpired(address(refunder), id);
        vm.prank(baseProxy);
        relay.refundExpired(address(refunder), id); // second time: caught, nothing moves
        assertEq(baseToken.balanceOf(user), 1_000e6, "refunded exactly once");
        assertEq(baseToken.balanceOf(address(relay)), 0, "relay never holds tokens");
    }

    function test_refunder_reactOnlySystem() public {
        IReactive.LogRecord memory l;
        vm.expectRevert();
        refunder.react(l);
    }

    function test_refunder_ignoresOtherContractsAndChains() public {
        IReactive.LogRecord memory l;
        l.chainId = BASE_SEPOLIA;
        l.contractAddress = stranger; // not OriginSettler
        l.topic0 = refunder.OPEN_TOPIC_0();
        l.topic1 = 1;
        l.opCode = 3;
        vm.prank(0x8888888888888888888888888888888888888888);
        refunder.react(l);
        l.contractAddress = address(origin);
        l.chainId = UNICHAIN_SEPOLIA; // wrong chain
        vm.prank(0x8888888888888888888888888888888888888888);
        refunder.react(l);
        assertEq(refunder.queueLength(), 0);
    }

    function test_owner_controls() public {
        vm.expectRevert(SnapfillRefunder.AlreadyConfigured.selector);
        refunder.configure(address(relay));

        vm.startPrank(stranger);
        vm.expectRevert(SnapfillRefunder.NotOwner.selector);
        refunder.pause();
        vm.expectRevert(SnapfillRefunder.NotOwner.selector);
        refunder.retryRefund(bytes32(uint256(1)));
        vm.stopPrank();

        vm.expectRevert(SnapfillRefunder.NotTracked.selector);
        refunder.retryRefund(bytes32(uint256(1)));
    }

    function test_pause_stopsTicks_resumeContinues() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6);
        _settleLogs();
        refunder.pause();
        _toRefundable(o);
        assertEq(_refundCallbacks(_tick()), 0, "paused: no cron delivered");
        assertEq(uint8(_state(id)), uint8(SnapfillRefunder.State.Pending), "still tracked");
        refunder.resume();
        assertEq(_refundCallbacks(_tick()), 1, "resumed");
        assertEq(baseToken.balanceOf(user), 1_000e6);
    }
}
