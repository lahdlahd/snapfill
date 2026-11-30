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
import {TestToken} from "../src/TestToken.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";

/// @notice End-to-end tests of the SNAPFILL loop on Reactive's official Omni test harness, which runs
///         the real Omni system contract and callback proxies:
///         Open (Base Sepolia) + Filled (Unichain Sepolia) -> react() on Reactive -> settle() callback.
contract SnapfillTest is ReactiveTest {
    uint256 constant LASNA = 5318007;
    uint256 constant BASE_SEPOLIA = 84532;
    uint256 constant UNICHAIN_SEPOLIA = 1301;
    uint256 constant REFUND_GRACE = 15 minutes;

    bytes32 constant SETTLED_TOPIC =
        keccak256("Settled(bytes32,address,uint256,uint256,bytes32,uint256,uint64)");
    bytes32 constant SETTLE_IGNORED_TOPIC = keccak256("SettleIgnored(bytes32,uint8)");

    address user = makeAddr("user");
    address recipient = makeAddr("recipient");
    address solver = makeAddr("solver");
    address solverRepay = makeAddr("solverRepay");

    TestToken baseToken; // on Base Sepolia
    TestToken uniToken; // on Unichain Sepolia
    OriginSettler origin;
    DestinationSettler dest;
    SnapfillReactive reactive;
    address baseProxy;

    function setUp() public {
        vm.warp(1_764_000_000);
        _reactiveSetUp(LASNA);
        baseProxy = _registerChain(BASE_SEPOLIA);
        _registerChain(UNICHAIN_SEPOLIA);

        // Same deployment order as on testnet: destination, reactive, origin, then configure.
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

        _registerContract(LASNA, address(reactive));
        _registerContract(BASE_SEPOLIA, address(origin));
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

    function _open(uint256 inAmt, uint256 outAmt) internal returns (bytes32 id, OrderLib.Order memory o) {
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
            outputAmount: outAmt,
            recipient: recipient,
            fillDeadline: deadline
        });
        vm.prank(user);
        id = origin.open(address(baseToken), inAmt, address(uniToken), outAmt, recipient, deadline);
        assertEq(id, OrderLib.orderId(o), "origin and test derive the same order ID");
    }

    function _fill(OrderLib.Order memory o) internal returns (bytes32 id) {
        _switchToChain(UNICHAIN_SEPOLIA);
        vm.prank(solver);
        id = dest.fill(o, solverRepay);
    }

    function _stage(bytes32 id) internal view returns (SnapfillReactive.Stage s) {
        (s,,,) = reactive.orders(id);
    }

    function _status(bytes32 id) internal view returns (OriginSettler.Status s) {
        (s,,,,,) = origin.orders(id);
    }

    // ------------------------------------------------------------------ happy path

    function test_fullLoop_openFillSettle() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);

        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Subsidized);

        assertEq(r.length, 1, "exactly one settlement callback");
        assertTrue(r[0].success, "callback delivered");
        assertEq(r[0].destChainId, BASE_SEPOLIA);
        assertEq(r[0].recipient, address(origin));
        assertEq(r[0].sender, address(reactive), "injected sender is the reactive contract");

        assertEq(uniToken.balanceOf(recipient), 99e6, "recipient paid on Unichain");
        assertEq(baseToken.balanceOf(solverRepay), 100e6, "solver repaid on Base");
        assertEq(baseToken.balanceOf(address(origin)), 0, "nothing left locked");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Settled));
        assertEq(uint8(_stage(id)), uint8(SnapfillReactive.Stage.Settling));
        _assertEmitted(address(origin), SETTLED_TOPIC);
    }

    /// The fill's transaction hash and block travel from the Unichain log into the Base settlement,
    /// so the Base `Settled` event points at the exact fill it paid for. (The harness leaves txHash at
    /// 0 because Foundry has no real transaction hashes, so this test hands react() a log directly.)
    function test_settlementCarriesFillProof() public {
        (bytes32 id,) = _open(100e6, 99e6);
        _switchToChain(LASNA);
        _react(FeeMode.Subsidized); // reactive sees the Open

        uint256 fillTx = uint256(keccak256("unichain fill tx"));
        IReactive.LogRecord memory fillLog = IReactive.LogRecord({
            chainId: UNICHAIN_SEPOLIA,
            contractAddress: address(dest),
            topic0: reactive.FILLED_TOPIC_0(),
            topic1: uint256(id),
            topic2: uint256(uint160(solver)),
            topic3: 0,
            data: abi.encode(solverRepay, BASE_SEPOLIA, address(origin), recipient, uint256(99e6)),
            blockNumber: 4242,
            opCode: 3,
            blockHash: 7,
            txHash: fillTx,
            logIndex: 0
        });
        vm.expectEmit(address(reactive));
        emit SnapfillReactive.SettlementRequested(id, solverRepay, fillTx);
        vm.prank(OmniConstants.SYSTEM_ADDR);
        reactive.react(fillLog);

        (, address repayTo, uint256 storedTx, uint256 storedBlock) = reactive.orders(id);
        assertEq(repayTo, solverRepay);
        assertEq(storedTx, fillTx);
        assertEq(storedBlock, 4242);

        // Deliver the settlement exactly as the proxy would and check the proof lands on Base.
        _switchToChain(BASE_SEPOLIA);
        vm.expectEmit(address(origin));
        emit OriginSettler.Settled(
            id, solverRepay, 100e6, UNICHAIN_SEPOLIA, bytes32(fillTx), 4242, uint64(block.timestamp)
        );
        vm.prank(baseProxy);
        origin.settle(address(reactive), id, solverRepay, UNICHAIN_SEPOLIA, fillTx, 4242);
    }

    function test_manyOrders_eachSettledOnce() public {
        bytes32[] memory ids = new bytes32[](5);
        for (uint256 i; i < 5; ++i) {
            OrderLib.Order memory o;
            (ids[i], o) = _open(10e6 + i, 10e6);
            _fill(o);
        }
        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Subsidized);

        assertEq(r.length, 5);
        for (uint256 i; i < 5; ++i) {
            assertTrue(r[i].success);
            assertEq(uint8(_status(ids[i])), uint8(OriginSettler.Status.Settled));
        }
        assertEq(baseToken.balanceOf(solverRepay), 50e6 + 10);
    }

    // ------------------------------------------------------------------ ordering and duplicates

    /// Reactive reads each chain independently, so a fill can reach react() before its order.
    function test_fillSeenBeforeOpen_isHeldThenSettled() public {
        // Build the order the user is about to open, fill it first, then open it.
        _switchToChain(BASE_SEPOLIA);
        uint32 deadline = uint32(block.timestamp + 10 minutes);
        OrderLib.Order memory o = OrderLib.Order({
            originChainId: BASE_SEPOLIA,
            originSettler: address(origin),
            user: user,
            nonce: 0,
            inputToken: address(baseToken),
            inputAmount: 100e6,
            destChainId: UNICHAIN_SEPOLIA,
            destSettler: address(dest),
            outputToken: address(uniToken),
            outputAmount: 99e6,
            recipient: recipient,
            fillDeadline: deadline
        });
        bytes32 id = _fill(o);

        _switchToChain(LASNA);
        CallbackResult[] memory r1 = _react(FeeMode.Subsidized);
        assertEq(r1.length, 0, "no payout before the order is seen");
        assertEq(uint8(_stage(id)), uint8(SnapfillReactive.Stage.FillPending));

        _switchToChain(BASE_SEPOLIA);
        vm.prank(user);
        origin.open(address(baseToken), 100e6, address(uniToken), 99e6, recipient, deadline);

        _switchToChain(LASNA);
        CallbackResult[] memory r2 = _react(FeeMode.Subsidized);
        assertEq(r2.length, 1, "held fill settles once the order appears");
        assertTrue(r2[0].success);
        assertEq(baseToken.balanceOf(solverRepay), 100e6);
    }

    /// A log delivered twice must not pay twice.
    function test_duplicateFillLog_requestsOnce() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);
        _switchToChain(LASNA);
        _react(FeeMode.Subsidized);

        IReactive.LogRecord memory dup = IReactive.LogRecord({
            chainId: UNICHAIN_SEPOLIA,
            contractAddress: address(dest),
            topic0: reactive.FILLED_TOPIC_0(),
            topic1: uint256(id),
            topic2: uint256(uint160(solver)),
            topic3: 0,
            data: abi.encode(solverRepay, BASE_SEPOLIA, address(origin), recipient, uint256(99e6)),
            blockNumber: 1,
            opCode: 3,
            blockHash: 1,
            txHash: 123,
            logIndex: 0
        });

        vm.expectEmit(address(reactive));
        emit SnapfillReactive.DuplicateIgnored(id, reactive.FILLED_TOPIC_0(), 123);
        vm.prank(OmniConstants.SYSTEM_ADDR);
        reactive.react(dup);
    }

    /// Even if two settlement callbacks reach the origin, the solver is paid once.
    function test_originSettleIsIdempotent() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);
        _switchToChain(LASNA);
        _react(FeeMode.Subsidized);

        _switchToChain(BASE_SEPOLIA);
        vm.expectEmit(address(origin));
        emit OriginSettler.SettleIgnored(id, OriginSettler.Status.Settled);
        vm.prank(baseProxy);
        origin.settle(address(reactive), id, solverRepay, UNICHAIN_SEPOLIA, 1, 1);
        assertEq(baseToken.balanceOf(solverRepay), 100e6, "paid exactly once");
    }

    function test_retrySettlement_isSafe() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);
        _switchToChain(LASNA);
        _react(FeeMode.Subsidized);

        reactive.retrySettlement(id); // owner (this test contract) re-requests the callback
        CallbackResult[] memory r = _react(FeeMode.Subsidized);
        assertEq(r.length, 1, "retry delivered");
        assertTrue(r[0].success, "retry does not revert");
        assertEq(baseToken.balanceOf(solverRepay), 100e6, "still paid once");
        _assertEmitted(address(origin), SETTLE_IGNORED_TOPIC);
    }

    function test_retrySettlement_onlyOwner_onlySettling() public {
        (bytes32 id,) = _open(100e6, 99e6);
        _switchToChain(LASNA);
        _react(FeeMode.Subsidized);

        vm.expectRevert(
            abi.encodeWithSelector(SnapfillReactive.NotSettling.selector, SnapfillReactive.Stage.Opened)
        );
        reactive.retrySettlement(id);

        vm.prank(solver);
        vm.expectRevert(SnapfillReactive.NotOwner.selector);
        reactive.retrySettlement(id);
    }

    // ------------------------------------------------------------------ fills that must not pay

    function test_fillWithChangedTerms_neverPays() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        o.outputAmount = 1; // solver tries to underpay
        bytes32 badId = _fill(o);
        assertTrue(badId != id, "changed terms give a different order ID");

        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Subsidized);
        assertEq(r.length, 0, "no payout for an underpaid fill");
        assertEq(uint8(_stage(id)), uint8(SnapfillReactive.Stage.Opened), "real order still open");
        assertEq(baseToken.balanceOf(solverRepay), 0);
    }

    function test_fillOfOrderFromAnotherOrigin_isRejected() public {
        _switchToChain(UNICHAIN_SEPOLIA);
        OrderLib.Order memory o = OrderLib.Order({
            originChainId: BASE_SEPOLIA,
            originSettler: makeAddr("someOtherSettler"),
            user: user,
            nonce: 0,
            inputToken: address(baseToken),
            inputAmount: 100e6,
            destChainId: UNICHAIN_SEPOLIA,
            destSettler: address(dest),
            outputToken: address(uniToken),
            outputAmount: 99e6,
            recipient: recipient,
            fillDeadline: uint32(block.timestamp + 10 minutes)
        });
        bytes32 id = _fill(o);

        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Subsidized);
        assertEq(r.length, 0);
        assertEq(uint8(_stage(id)), uint8(SnapfillReactive.Stage.None), "not even held");
    }

    /// An Open event from a look-alike contract is not subscribed to, so it never reaches react().
    function test_openFromUnknownContract_isIgnored() public {
        _switchToChain(BASE_SEPOLIA);
        OriginSettler fake = new OriginSettler(
            IPayable(payable(baseProxy)), address(reactive), UNICHAIN_SEPOLIA, address(dest), REFUND_GRACE
        );
        _registerContract(BASE_SEPOLIA, address(fake));
        baseToken.mint(user, 100e6);
        vm.startPrank(user);
        baseToken.approve(address(fake), 100e6);
        bytes32 id = fake.open(
            address(baseToken), 100e6, address(uniToken), 99e6, recipient, uint32(block.timestamp + 600)
        );
        vm.stopPrank();

        _switchToChain(LASNA);
        _react(FeeMode.Subsidized);
        assertEq(uint8(_stage(id)), uint8(SnapfillReactive.Stage.None));
    }

    // ------------------------------------------------------------------ callback authentication

    function test_settle_rejectsDirectCaller() public {
        (bytes32 id,) = _open(100e6, 99e6);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, solver, baseProxy));
        origin.settle(address(reactive), id, solver, UNICHAIN_SEPOLIA, 1, 1);
    }

    function test_settle_rejectsOtherReactiveContract() public {
        (bytes32 id,) = _open(100e6, 99e6);
        address impostor = makeAddr("impostorReactive");
        vm.prank(baseProxy);
        vm.expectRevert(
            abi.encodeWithSelector(
                AbstractCallback.CallbackNotAuthorized.selector, impostor, address(reactive)
            )
        );
        origin.settle(impostor, id, solver, UNICHAIN_SEPOLIA, 1, 1);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory l;
        vm.expectRevert();
        reactive.react(l);
    }

    function test_configure_onlyOnce_onlyOwner() public {
        vm.expectRevert(SnapfillReactive.AlreadyConfigured.selector);
        reactive.configure(address(origin), address(dest));

        SnapfillReactive r2 = new SnapfillReactive(BASE_SEPOLIA, UNICHAIN_SEPOLIA);
        vm.prank(solver);
        vm.expectRevert(SnapfillReactive.NotOwner.selector);
        r2.configure(address(origin), address(dest));
    }

    // ------------------------------------------------------------------ destination rules

    function test_fill_rejectsAfterDeadline() public {
        (, OrderLib.Order memory o) = _open(100e6, 99e6);
        vm.warp(o.fillDeadline + 1);
        _switchToChain(UNICHAIN_SEPOLIA);
        vm.prank(solver);
        vm.expectRevert(DestinationSettler.DeadlinePassed.selector);
        dest.fill(o, solverRepay);
    }

    function test_fill_rejectsDoubleFill() public {
        (, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);
        vm.prank(solver);
        vm.expectRevert(DestinationSettler.AlreadyFilled.selector);
        dest.fill(o, solverRepay);
    }

    function test_fill_rejectsWrongChain() public {
        (, OrderLib.Order memory o) = _open(100e6, 99e6);
        _switchToChain(BASE_SEPOLIA); // not the destination chain
        vm.prank(solver);
        vm.expectRevert(DestinationSettler.WrongDestination.selector);
        dest.fill(o, solverRepay);
    }

    // ------------------------------------------------------------------ refunds

    function test_refund_afterDeadlineAndGrace() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _switchToChain(BASE_SEPOLIA);

        vm.warp(uint256(o.fillDeadline) + REFUND_GRACE);
        vm.expectRevert();
        origin.refund(id);

        vm.warp(uint256(o.fillDeadline) + REFUND_GRACE + 1);
        origin.refund(id);
        assertEq(baseToken.balanceOf(user), 1_000e6, "user made whole");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Refunded));
    }

    function test_lateSettlementAfterRefund_paysNothing() public {
        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);
        _switchToChain(BASE_SEPOLIA);
        vm.warp(uint256(o.fillDeadline) + REFUND_GRACE + 1);
        origin.refund(id);

        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Subsidized);
        assertEq(r.length, 1);
        assertTrue(r[0].success, "late callback does not revert");
        assertEq(baseToken.balanceOf(solverRepay), 0, "no double spend of the locked funds");
        _assertEmitted(address(origin), SETTLE_IGNORED_TOPIC);
    }

    function test_open_rejectsBadInput() public {
        _switchToChain(BASE_SEPOLIA);
        vm.startPrank(user);
        vm.expectRevert(OriginSettler.InvalidOrder.selector);
        origin.open(address(baseToken), 0, address(uniToken), 1, recipient, uint32(block.timestamp + 60));
        vm.expectRevert(OriginSettler.InvalidOrder.selector);
        origin.open(address(baseToken), 1, address(uniToken), 1, recipient, uint32(block.timestamp));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ real fee accounting

    /// Runs the loop with the real gas-charging machinery: the reactive contract pays for react() in
    /// REACT and the origin settler pays for the callback in ETH, from their own balances.
    function test_fullLoop_meteredFees() public {
        _fund(address(reactive), 1 ether);
        _fund(address(origin), 0.1 ether);
        vm.txGasPrice(1 gwei);

        (bytes32 id, OrderLib.Order memory o) = _open(100e6, 99e6);
        _fill(o);

        uint256 rcBefore = address(reactive).balance;
        uint256 osBefore = address(origin).balance;

        _switchToChain(LASNA);
        CallbackResult[] memory r = _react(FeeMode.Metered);

        assertEq(r.length, 1);
        assertTrue(r[0].success, "callback delivered with real fees");
        assertEq(uint8(_status(id)), uint8(OriginSettler.Status.Settled));
        assertLt(address(reactive).balance, rcBefore, "reactive contract paid for react()");
        assertLt(address(origin).balance, osBefore, "origin settler paid for the callback");
        assertEq(IPayable(payable(OmniConstants.SYSTEM_ADDR)).debt(address(reactive)), 0, "no debt");
        assertEq(IPayable(payable(baseProxy)).debt(address(origin)), 0, "no debt");
    }
}
